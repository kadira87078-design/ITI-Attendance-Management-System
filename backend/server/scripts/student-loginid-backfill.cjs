"use strict";

/**
 * Student Login ID audit/backfill (Phase 7, Requirement 6) — PREPARED ONLY.
 *
 * Login ID convention (existing institute convention, verified in code):
 *   ROLLNUMBER + TRADECODE + "@LMIT"   e.g. 9601ELEC@LMIT
 * Roll numbers are unique (enforced at provisioning); trade codes are the
 * canonical upper-case trade document IDs. Existing non-empty Login IDs
 * are PRESERVED (reported as divergent for manual review, never silently
 * overwritten). Unassigned students (no trade) correctly have no Login ID.
 *
 * Safety:
 *  - DRY-RUN by default (reads only). `--apply` requires
 *    ITI_LOGINID_MIGRATION_APPLY=1. Refuses to start without emulator or
 *    GOOGLE_APPLICATION_CREDENTIALS (checked before Admin SDK load).
 *  - Students without a verified `uid` field are reported
 *    (`unresolvedOwner`) and skipped — ownership is never guessed from the
 *    studentKey document ID.
 *  - Colliding candidates (same Login ID for 2+ students) are conflicts
 *    and skipped. Unknown trade codes are reported and skipped.
 *  - Idempotent: already-correct docs are untouched; users-mirror sync is
 *    written only when it differs.
 *  - Rollback: `--rollback --report=<apply-report>` lists/restores the
 *    exact previous values recorded at apply time (owner/passive checks;
 *    destructive execution requires `--execute` + the env gate).
 *  - Every action is recorded in the JSON report (--report=<path>).
 *
 * This script does NOT touch Auth passwords, emails, phones, attendance,
 * or enrollments. Student password standardization needs no data
 * migration for new accounts (code policy); resetting existing students'
 * passwords is a separate, explicitly-approved operation — see the
 * Phase 7 report for the affected-account count and procedure. This
 * script intentionally contains no password-reset capability.
 */

function expectedLoginId(rollNumber, tradeId) {
  const roll = String(rollNumber || "").trim().toUpperCase();
  const trade = String(tradeId || "").trim().toUpperCase();
  if (!roll || !trade) return null;
  return `${roll}${trade}@LMIT`;
}

/**
 * students: [{ id, data }]  users: [{ id, data }]  tradeIds: iterable of canonical trade doc IDs
 */
function planLoginIdBackfill({ students = [], users = [], tradeIds = [] } = {}) {
  const tradeSet = new Set([...tradeIds].map((t) => String(t).trim().toUpperCase()));
  const usersByUid = new Map();
  for (const u of users) {
    const uid = (u.data && typeof u.data.uid === "string" && u.data.uid.trim()) || u.id;
    usersByUid.set(uid, u);
  }

  const actions = [];
  const alreadyCorrect = [];
  const divergent = [];
  const unresolvedOwner = [];
  const missingStudentId = [];
  const unassigned = [];
  const inconsistentUnassigned = [];
  const unknownTrade = [];

  const candidateOwners = new Map(); // candidate -> [studentDocId]
  const planned = [];

  for (const entry of students) {
    const data = entry.data || {};
    const uid = typeof data.uid === "string" && data.uid.trim() !== "" ? data.uid.trim() : null;
    if (!uid) {
      unresolvedOwner.push({ studentDocId: entry.id, reason: "students doc has no uid field" });
      continue;
    }
    const roll = String(data.rollNumber || "").trim().toUpperCase();
    const tradeRaw = String(data.tradeId || "").trim();
    if (!roll) {
      missingStudentId.push({ studentDocId: entry.id, uid });
      continue;
    }
    if (!tradeRaw) {
      if (data.loginId) {
        inconsistentUnassigned.push({ studentDocId: entry.id, uid, loginId: data.loginId });
      } else {
        unassigned.push({ studentDocId: entry.id, uid });
      }
      continue;
    }
    const tradeUpper = tradeRaw.toUpperCase();
    if (tradeSet.size > 0 && !tradeSet.has(tradeUpper)) {
      unknownTrade.push({ studentDocId: entry.id, uid, tradeId: tradeRaw });
      continue;
    }
    const candidate = expectedLoginId(roll, tradeUpper);
    const existing = typeof data.loginId === "string" && data.loginId.trim() ? data.loginId.trim() : null;
    const userDoc = usersByUid.get(uid);
    const usersLoginId =
      userDoc && typeof userDoc.data.loginId === "string" && userDoc.data.loginId.trim()
        ? userDoc.data.loginId.trim()
        : null;

    if (existing && existing !== candidate) {
      divergent.push({ studentDocId: entry.id, uid, existingLoginId: existing, candidate });
      continue;
    }
    if (!candidateOwners.has(candidate)) candidateOwners.set(candidate, []);
    candidateOwners.get(candidate).push(entry.id);
    planned.push({ entry, uid, candidate, existing, usersLoginId, userDoc });
  }

  const conflicts = [];
  const conflictedCandidates = new Set();
  for (const item of planned) {
    const owners = candidateOwners.get(item.candidate) || [];
    if (owners.length > 1) {
      if (!conflictedCandidates.has(item.candidate)) {
        conflictedCandidates.add(item.candidate);
        conflicts.push({ loginId: item.candidate, studentDocIds: owners });
      }
      continue;
    }
    const writeStudent = item.existing !== item.candidate;
    const writeUsers = item.usersLoginId !== item.candidate;
    if (!writeStudent && !writeUsers) {
      alreadyCorrect.push({ studentDocId: item.entry.id, uid: item.uid, loginId: item.candidate });
      continue;
    }
    actions.push({
      studentDocId: item.entry.id,
      uid: item.uid,
      loginId: item.candidate,
      writeStudent,
      writeUsers,
      previous: { studentLoginId: item.existing, usersLoginId: item.usersLoginId },
    });
  }

  return {
    actions,
    alreadyCorrect,
    divergent,
    unresolvedOwner,
    missingStudentId,
    unassigned,
    inconsistentUnassigned,
    unknownTrade,
    conflicts,
  };
}

function requireCredentialsGate() {
  const emulatorMode = Boolean(
    process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST,
  );
  if (!emulatorMode && !process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    console.error(
      "Refusing to start: set FIRESTORE_EMULATOR_HOST (emulator) or GOOGLE_APPLICATION_CREDENTIALS (real project).",
    );
    process.exit(2);
  }
}

async function runRollback(args) {
  const reportArg = args.find((a) => a.startsWith("--report="));
  const reportPath = reportArg ? reportArg.split("=").slice(1).join("=") : null;
  if (!reportPath) {
    console.error("Rollback requires --report=<apply-report.json>.");
    process.exit(2);
  }
  const fs = require("fs");
  const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
  const applied = (report.apply && report.apply.appliedActions) || null;
  if (!Array.isArray(applied)) {
    console.error("Refusing rollback: report has no apply.appliedActions recorded.");
    process.exit(2);
  }
  if (!args.includes("--execute")) {
    console.log(
      JSON.stringify({ event: "loginid-rollback-plan", entries: applied.length, note: "Dry listing only; add --execute with ITI_LOGINID_MIGRATION_APPLY=1 to restore previous values." }),
    );
    return;
  }
  if (process.env.ITI_LOGINID_MIGRATION_APPLY !== "1") {
    console.error("Refusing destructive rollback: set ITI_LOGINID_MIGRATION_APPLY=1 in an approved window.");
    process.exit(2);
  }
  requireCredentialsGate();
  const { adminDb } = require("../src/admin");
  let restored = 0;
  const failures = [];
  for (const action of applied) {
    try {
      if (action.writeStudent) {
        await adminDb.collection("students").doc(action.studentDocId)
          .update({ loginId: action.previous.studentLoginId || null, updatedAt: new Date() });
      }
      if (action.writeUsers) {
        await adminDb.collection("users").doc(action.uid)
          .update({ loginId: action.previous.usersLoginId || null, updatedAt: new Date() });
      }
      restored += 1;
    } catch (err) {
      failures.push({ studentDocId: action.studentDocId, error: err.message });
    }
  }
  console.log(JSON.stringify({ event: "loginid-rollback-complete", restored, failures }));
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--rollback")) {
    await runRollback(args);
    return;
  }
  const apply = args.includes("--apply");
  const reportArg = args.find((a) => a.startsWith("--report="));
  const reportPath = reportArg
    ? reportArg.split("=").slice(1).join("=")
    : "./loginid-backfill-report.json";

  if (apply && process.env.ITI_LOGINID_MIGRATION_APPLY !== "1") {
    console.error("Refusing to apply: set ITI_LOGINID_MIGRATION_APPLY=1 (with --apply) only inside an approved window.");
    process.exit(2);
  }
  requireCredentialsGate();

  const { adminDb } = require("../src/admin");
  const fs = require("fs");
  const [studentsSnap, usersSnap, tradesSnap] = await Promise.all([
    adminDb.collection("students").get(),
    adminDb.collection("users").get(),
    adminDb.collection("trades").get(),
  ]);
  const students = studentsSnap.docs.map((d) => ({ id: d.id, data: d.data() || {} }));
  const users = usersSnap.docs.map((d) => ({ id: d.id, data: d.data() || {} }));
  const tradeIds = tradesSnap.docs.map((d) => d.id);

  const plan = planLoginIdBackfill({ students, users, tradeIds });
  const summary = {
    mode: apply ? "apply" : "dry-run",
    generatedAt: new Date().toISOString(),
    counts: {
      students: students.length,
      users: users.length,
      trades: tradeIds.length,
      actions: plan.actions.length,
      alreadyCorrect: plan.alreadyCorrect.length,
      divergent: plan.divergent.length,
      unresolvedOwner: plan.unresolvedOwner.length,
      missingStudentId: plan.missingStudentId.length,
      unassigned: plan.unassigned.length,
      inconsistentUnassigned: plan.inconsistentUnassigned.length,
      unknownTrade: plan.unknownTrade.length,
      conflicts: plan.conflicts.length,
    },
  };
  console.log(JSON.stringify({ event: "loginid-plan", ...summary }));
  const report = { ...summary, plan };
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ event: "loginid-report-written", reportPath }));
  if (!apply) {
    console.log(JSON.stringify({ event: "loginid-dry-run-complete", note: "No writes performed." }));
    return;
  }

  const failures = [];
  const appliedActions = [];
  for (const action of plan.actions) {
    try {
      if (action.writeStudent) {
        await adminDb.collection("students").doc(action.studentDocId)
          .update({ loginId: action.loginId, updatedAt: new Date() });
      }
      if (action.writeUsers) {
        await adminDb.collection("users").doc(action.uid)
          .update({ loginId: action.loginId, updatedAt: new Date() });
      }
      appliedActions.push(action);
    } catch (err) {
      failures.push({ studentDocId: action.studentDocId, uid: action.uid, error: err.message });
    }
  }
  report.apply = { appliedActions, failures };
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ event: "loginid-apply-complete", applied: appliedActions.length, failures: failures.length }));
}

if (require.main === module) {
  main().catch((err) => {
    console.error(JSON.stringify({ event: "loginid-migration-failed", message: err.message }));
    process.exit(1);
  });
}

module.exports = { expectedLoginId, planLoginIdBackfill };
