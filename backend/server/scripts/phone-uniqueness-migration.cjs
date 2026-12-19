"use strict";

/**
 * Phone-uniqueness migration (Phase 2 / hardened in Phase 2.2 B3).
 *
 * Backfills `phoneNormalized` on users/students/teachers docs and creates
 * `phone_index/{normalizedPhone}` reservations for existing non-empty
 * phone numbers, so server-side uniqueness enforcement has an authoritative
 * index instead of relying on legacy full-collection scans.
 *
 * Safety properties:
 *  - DRY-RUN by default. `--apply` (and destructive `--rollback`) require
 *    the environment variable ITI_PHONE_MIGRATION_APPLY=1.
 *  - Refuses to start (before any Admin SDK load) unless emulator mode or
 *    GOOGLE_APPLICATION_CREDENTIALS is configured.
 *  - Reads existing `phone_index` records in dry-run and reports foreign
 *    ownership conflicts / orphan index entries BEFORE any apply.
 *  - Verified UID ownership only: students docs without a `uid` field (and
 *    users/teachers docs whose `uid` field contradicts the doc ID, their
 *    Auth UID key) are reported as `unresolvedOwner` and NEVER reserved
 *    under a guessed owner (document IDs of students are studentKeys).
 *  - Duplicate numbers across owners and divergent mirrors are reported
 *    for manual resolution and skipped — never auto-chosen.
 *  - Never overwrites a foreign `phone_index` entry (transaction owner
 *    check at apply time too, in case the index changed after planning).
 *  - Never invents phone numbers; missing phones are listed only.
 *  - Idempotent: already-reserved numbers are recognized; re-running is a
 *    no-op for completed entries. Apply is fault-isolated per reservation
 *    (failures collected into the report, loop continues).
 *  - Auditable: JSON report (--report=<path>) records plan + apply/rollback
 *    actions. The report contains phone numbers — treat as sensitive.
 *
 * Usage:
 *   node scripts/phone-uniqueness-migration.cjs             # dry-run
 *   ITI_PHONE_MIGRATION_APPLY=1 node scripts/phone-uniqueness-migration.cjs --apply
 *   node scripts/phone-uniqueness-migration.cjs --rollback --report=<apply-report.json>          # plan only
 *   ITI_PHONE_MIGRATION_APPLY=1 node scripts/phone-uniqueness-migration.cjs --rollback --report=<apply-report.json> --execute
 *
 * `--execute` is required for rollback to write; without it rollback only
 * lists what would be deleted. Rollback deletes an index doc only when its
 * current owner still matches the owner recorded at apply time.
 */

// Local mirror of handlers.normalizePhoneNumber (identical on purpose:
// scripts must not trigger Admin SDK initialization on import).
function normalizePhoneNumber(value) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw new Error("Phone number must be a string.");
  }
  const raw = value.trim();
  if (!raw) return "";
  if (!/^\+?[0-9\s().-]+$/.test(raw)) {
    throw new Error(
      "Phone number may contain only digits, spaces, hyphens, dots, parentheses and an optional leading +.",
    );
  }
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) {
    throw new Error("Phone number must contain between 7 and 15 digits.");
  }
  return digits;
}

// Verified UID ownership (Phase 2.2 B3): never guess an owner from a
// document ID except where the collection is keyed by Auth UID by
// construction (users/teachers, after checking any uid field agrees).
function ownerUidOf(collectionName, id, data) {
  const uid =
    data && typeof data.uid === "string" && data.uid.trim() !== ""
      ? data.uid.trim()
      : null;
  if (collectionName === "students") {
    // students/{studentKey}: the Auth UID lives only in the uid field.
    return uid;
  }
  if (uid && uid !== id) return null; // contradictory record: ambiguous
  return id;
}

/**
 * entries:       [{ collection, id, data }]
 * existingIndex: [{ phone, uid }]  (phone = normalized doc ID)
 * Returns { reservations, alreadyReserved, conflicts, divergent, invalid,
 *           missing, unresolvedOwner, indexOrphans }
 * A phone in `alreadyReserved` already has a correct index entry and needs
 * only phoneNormalized mirroring. `conflicts` includes duplicate-across-
 * owners and foreign-owned existing index entries.
 */
function planPhoneMigration(entries, existingIndex = []) {
  const byOwner = new Map();
  const invalid = [];
  const missing = [];
  const unresolvedOwner = [];

  for (const entry of entries || []) {
    const { collection, id } = entry;
    const data = entry.data || {};
    const ownerUid = ownerUidOf(collection, id, data);
    const rawPhone = typeof data.phone === "string" ? data.phone.trim() : "";
    if (!ownerUid) {
      unresolvedOwner.push({
        collection,
        id,
        reason:
          collection === "students"
            ? "students doc has no uid field (verified Auth UID ownership unavailable)"
            : "users/teachers doc uid field contradicts document ID",
        phone: rawPhone || null,
      });
      continue;
    }
    if (!byOwner.has(ownerUid)) byOwner.set(ownerUid, { sources: [], phones: new Map() });
    const owner = byOwner.get(ownerUid);
    owner.sources.push({ collection, id });

    if (!rawPhone) {
      missing.push({ collection, id, ownerUid });
      continue;
    }
    let normalized;
    try {
      normalized = normalizePhoneNumber(rawPhone);
    } catch (err) {
      invalid.push({ collection, id, ownerUid, phone: rawPhone, reason: err.message });
      continue;
    }
    if (!normalized) {
      missing.push({ collection, id, ownerUid });
      continue;
    }
    if (!owner.phones.has(normalized)) owner.phones.set(normalized, []);
    owner.phones.get(normalized).push({ collection, id, phone: rawPhone });
  }

  const divergent = [];
  const phoneOwners = new Map();
  for (const [ownerUid, owner] of byOwner.entries()) {
    if (owner.phones.size > 1) {
      divergent.push({
        ownerUid,
        phones: [...owner.phones.keys()],
        sources: [...owner.phones.values()].flat(),
      });
      continue;
    }
    if (owner.phones.size === 1) {
      const [phone, sources] = [...owner.phones.entries()][0];
      if (!phoneOwners.has(phone)) phoneOwners.set(phone, new Map());
      phoneOwners.get(phone).set(ownerUid, sources);
    }
  }

  const indexByPhone = new Map();
  for (const idx of existingIndex || []) {
    if (idx && typeof idx.phone === "string" && idx.phone) indexByPhone.set(idx.phone, idx.uid || null);
  }

  const reservations = [];
  const alreadyReserved = [];
  const conflicts = [];
  const coveredIndexPhones = new Set();
  for (const [phone, owners] of phoneOwners.entries()) {
    if (owners.size > 1) {
      conflicts.push({
        phone,
        type: "duplicate-across-owners",
        ownerUids: [...owners.keys()],
        sources: [...owners.values()].flat(),
      });
      continue;
    }
    const [ownerUid, sources] = [...owners.entries()][0];
    if (indexByPhone.has(phone)) {
      const indexUid = indexByPhone.get(phone);
      coveredIndexPhones.add(phone);
      if (indexUid === ownerUid) {
        alreadyReserved.push({ phone, ownerUid, sources });
      } else {
        conflicts.push({
          phone,
          type: "existing-index-foreign-owner",
          ownerUids: [ownerUid, indexUid],
          sources,
        });
      }
      continue;
    }
    reservations.push({ phone, ownerUid, sources });
  }

  // Index inconsistencies: entries owned by someone whose docs do not
  // claim that number (orphans), including entries for phones involved in
  // conflicts above are already covered; anything else is reported.
  const indexOrphans = [];
  for (const [phone, uid] of indexByPhone.entries()) {
    if (coveredIndexPhones.has(phone)) continue;
    indexOrphans.push({ phone, uid });
  }

  return {
    reservations,
    alreadyReserved,
    conflicts,
    divergent,
    invalid,
    missing,
    unresolvedOwner,
    indexOrphans,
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
  const applied = (report.apply && report.apply.appliedReservations) || null;
  if (!Array.isArray(applied)) {
    console.error(
      "Refusing rollback: report has no apply.appliedReservations (only reservations created by a hardened apply can be rolled back automatically). Delete any other index entries manually after verifying ownership.",
    );
    process.exit(2);
  }
  const execute = args.includes("--execute");
  if (!execute) {
    console.log(
      JSON.stringify({
        event: "phone-migration-rollback-plan",
        entries: applied.length,
        note: "Dry listing only. Re-run with --execute and ITI_PHONE_MIGRATION_APPLY=1 to delete owner-matching entries created by that apply.",
      }),
    );
    return;
  }
  if (process.env.ITI_PHONE_MIGRATION_APPLY !== "1") {
    console.error(
      "Refusing destructive rollback: set ITI_PHONE_MIGRATION_APPLY=1 in an approved maintenance window.",
    );
    process.exit(2);
  }
  requireCredentialsGate();
  const { adminDb } = require("../src/admin");
  let deleted = 0;
  let skippedForeign = 0;
  let absent = 0;
  const failures = [];
  for (const entry of applied) {
    try {
      const ref = adminDb.collection("phone_index").doc(entry.phone);
      const outcome = await adminDb.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return "absent";
        if ((snap.data() || {}).uid !== entry.ownerUid) return "foreign";
        tx.delete(ref);
        return "deleted";
      });
      if (outcome === "deleted") deleted += 1;
      else if (outcome === "foreign") skippedForeign += 1;
      else absent += 1;
    } catch (err) {
      failures.push({ phone: entry.phone, ownerUid: entry.ownerUid, error: err.message });
    }
  }
  console.log(
    JSON.stringify({ event: "phone-migration-rollback-complete", deleted, skippedForeign, absent, failures }),
  );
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
    : "./phone-migration-report.json";

  if (apply && process.env.ITI_PHONE_MIGRATION_APPLY !== "1") {
    console.error(
      "Refusing to apply: set ITI_PHONE_MIGRATION_APPLY=1 (with --apply) only inside an approved maintenance window.",
    );
    process.exit(2);
  }
  requireCredentialsGate();

  // Lazy require: importing handlers/admin initializes the Admin SDK.
  const { adminDb } = require("../src/admin");
  const fs = require("fs");

  const entries = [];
  for (const collection of ["users", "students", "teachers"]) {
    const snap = await adminDb.collection(collection).get();
    for (const docSnap of snap.docs) {
      entries.push({ collection, id: docSnap.id, data: docSnap.data() || {} });
    }
  }
  const existingIndex = [];
  const indexSnap = await adminDb.collection("phone_index").get();
  for (const docSnap of indexSnap.docs) {
    existingIndex.push({ phone: docSnap.id, uid: (docSnap.data() || {}).uid || null });
  }

  const plan = planPhoneMigration(entries, existingIndex);
  const blocking =
    plan.conflicts.length + plan.divergent.length + plan.unresolvedOwner.length;
  const summary = {
    mode: apply ? "apply" : "dry-run",
    generatedAt: new Date().toISOString(),
    counts: {
      entries: entries.length,
      existingIndexEntries: existingIndex.length,
      reservations: plan.reservations.length,
      alreadyReserved: plan.alreadyReserved.length,
      conflicts: plan.conflicts.length,
      divergent: plan.divergent.length,
      invalid: plan.invalid.length,
      missingDocs: plan.missing.length,
      unresolvedOwner: plan.unresolvedOwner.length,
      indexOrphans: plan.indexOrphans.length,
      blockingItems: blocking,
    },
  };
  console.log(JSON.stringify({ event: "phone-migration-plan", ...summary }));

  const report = { ...summary, plan };
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ event: "phone-migration-report-written", reportPath }));

  if (!apply) {
    console.log(
      JSON.stringify({
        event: "phone-migration-dry-run-complete",
        note: "No writes performed. Resolve conflicts/divergent/unresolvedOwner/indexOrphans before applying.",
      }),
    );
    return;
  }

  // Apply: reservations (new index entries) + alreadyReserved (mirror only).
  // Fault-isolated per reservation; foreign-owner entries are never
  // overwritten (transaction re-checks ownership at write time).
  let reserved = 0;
  let mirrored = 0;
  let skippedForeign = 0;
  const failures = [];
  const appliedReservations = [];

  const mirrorSources = async (reservation) => {
    for (const source of reservation.sources) {
      const docRef = adminDb.collection(source.collection).doc(source.id);
      const snap = await docRef.get();
      if (!snap.exists) throw new Error(`source doc vanished: ${source.collection}/${source.id}`);
      const current = (snap.data() || {}).phoneNormalized || "";
      if (current !== reservation.phone) {
        await docRef.update({ phoneNormalized: reservation.phone, updatedAt: new Date() });
        mirrored += 1;
      }
    }
  };

  for (const reservation of plan.reservations) {
    try {
      const ref = adminDb.collection("phone_index").doc(reservation.phone);
      const outcome = await adminDb.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (snap.exists && (snap.data() || {}).uid !== reservation.ownerUid) return "foreign";
        if (snap.exists) return "already";
        tx.set(ref, {
          phoneNormalized: reservation.phone,
          uid: reservation.ownerUid,
          updatedAt: new Date(),
        });
        return "created";
      });
      if (outcome === "foreign") {
        skippedForeign += 1;
        console.log(
          JSON.stringify({
            event: "phone-migration-skip-foreign-index",
            phone: reservation.phone,
            ownerUid: reservation.ownerUid,
          }),
        );
        continue;
      }
      if (outcome === "created") {
        reserved += 1;
        appliedReservations.push({ phone: reservation.phone, ownerUid: reservation.ownerUid });
      }
      await mirrorSources(reservation);
    } catch (err) {
      failures.push({ phone: reservation.phone, ownerUid: reservation.ownerUid, error: err.message });
    }
  }

  for (const reservation of plan.alreadyReserved) {
    try {
      await mirrorSources(reservation);
    } catch (err) {
      failures.push({ phone: reservation.phone, ownerUid: reservation.ownerUid, error: err.message });
    }
  }

  const applySummary = {
    reserved,
    alreadyReservedMirrored: plan.alreadyReserved.length,
    mirrored,
    skippedForeign,
    failures,
    appliedReservations,
  };
  report.apply = applySummary;
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify({ event: "phone-migration-apply-complete", ...applySummary, appliedReservations: undefined }),
  );
  if (failures.length > 0) {
    console.log(
      JSON.stringify({ event: "phone-migration-apply-finished-with-failures", failureCount: failures.length }),
    );
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(JSON.stringify({ event: "phone-migration-failed", message: err.message }));
    process.exit(1);
  });
}

module.exports = { normalizePhoneNumber, planPhoneMigration, ownerUidOf };
