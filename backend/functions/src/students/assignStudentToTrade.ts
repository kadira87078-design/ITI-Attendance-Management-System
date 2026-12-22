/**
 * Student trade assignment Cloud Functions (mirror of the server backend's
 * assignStudentToTrade / unassignStudent / previewBulkAssignByRollRange /
 * assignStudentsByRollRange — behaviour must stay consistent).
 *
 * ADMIN only. Assignment state lives on the student document
 * (tradeId/batchId, "" when unassigned) plus the mirrored Login ID.
 * Already-assigned students are never silently moved; bulk range
 * assignment re-checks inside per-student transactions.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { resolveStudentDoc, studentAuthUidFromDoc } from "../utils/students";
import { getCallerUser, requireAdmin } from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";
import { assertLoginIdAvailable, registerLoginId, releaseLoginId } from "../utils/loginIdRegistry";

const ROLL_NUMERIC_RE = /^[0-9]+$/;

async function resolveAssignmentTarget(data: { tradeId?: string; batchId?: string }) {
  const tradeIdRaw = data?.tradeId;
  if (!tradeIdRaw || typeof tradeIdRaw !== "string" || tradeIdRaw.trim().length === 0) {
    throw new HttpsError("invalid-argument", "Trade is required for assignment.");
  }
  const tradeDoc = await adminDb.collection("trades").doc(tradeIdRaw.trim().toUpperCase()).get();
  if (!tradeDoc.exists) throw new HttpsError("not-found", "Trade not found.");
  // Batch is optional: when supplied it must exist and belong to the trade.
  let batchId = "";
  if (data?.batchId && typeof data.batchId === "string" && data.batchId.trim().length > 0) {
    const batchDoc = await adminDb.collection("batches").doc(data.batchId.trim()).get();
    if (!batchDoc.exists) throw new HttpsError("not-found", "Batch not found.");
    const batchTrade = String((batchDoc.data() || {}).tradeId || "").trim();
    if (batchTrade && batchTrade.toUpperCase() !== tradeDoc.id.toUpperCase()) {
      throw new HttpsError("failed-precondition", "Batch does not belong to the selected trade.");
    }
    batchId = batchDoc.id;
  }
  return { tradeId: tradeDoc.id, batchId };
}

function loginIdForAssignment(rollNumber: string, tradeId: string): string {
  return `${String(rollNumber || "").trim().toUpperCase()}${String(tradeId).trim().toUpperCase()}@LMIT`;
}

export interface AssignStudentToTradeRequest {
  studentUid: string;
  tradeId: string;
  batchId?: string;
}

export const assignStudentToTrade = onCall<AssignStudentToTradeRequest>(async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Authentication required.");
  const caller = await getCallerUser(request.auth.uid);
  requireAdmin(caller);
  const { studentUid, tradeId, batchId } = request.data || ({} as AssignStudentToTradeRequest);
  if (!studentUid || typeof studentUid !== "string" || studentUid.trim().length === 0) {
    throw new HttpsError("invalid-argument", "Student UID is required.");
  }
  const uid = studentUid.trim();
  const target = await resolveAssignmentTarget({ tradeId, batchId });
  const resolvedStudentDoc = await resolveStudentDoc(uid);
  const studentRef = adminDb
    .collection("students")
    .doc(resolvedStudentDoc ? resolvedStudentDoc.id : uid);
  const authUid = resolvedStudentDoc ? studentAuthUidFromDoc(resolvedStudentDoc, uid) : uid;
  let assignedRoll = "";
  let loginId: string | null = null;
  await adminDb.runTransaction(async (tx) => {
    const snap = await tx.get(studentRef);
    if (!snap.exists) throw new HttpsError("not-found", "Student not found.");
    const d = snap.data() || {};
    if (d.tradeId) {
      throw new HttpsError(
        "failed-precondition",
        `Student is already assigned to trade ${d.tradeId}${d.batchId ? ` (batch ${d.batchId})` : ""}. Reassignment is not allowed; remove the student from that trade first.`,
      );
    }
    assignedRoll = (d.rollNumber as string) || "";
    loginId = assignedRoll ? loginIdForAssignment(assignedRoll, target.tradeId) : null;
    const now = new Date();
    tx.update(studentRef, { tradeId: target.tradeId, batchId: target.batchId, loginId, updatedAt: now });
  });
  // Register the loginId in login_id_registry if it exists
  if (loginId && authUid) {
    await registerLoginId(loginId, authUid, "STUDENT", (await adminDb.collection("students").doc(resolvedStudentDoc ? resolvedStudentDoc.id : uid).get()).data()?.email || "");
  }
  await logAudit({
    actorUid: caller.uid,
    targetUid: uid,
    action: AuditAction.STUDENT_ASSIGNED,
    details: { studentUid: uid, rollNumber: assignedRoll, tradeId: target.tradeId, batchId: target.batchId, loginId, assignedBy: caller.uid },
  });
  return { uid, tradeId: target.tradeId, batchId: target.batchId, loginId, notice: target.batchId ? `Student assigned to ${target.tradeId} (batch ${target.batchId}).` : `Student assigned to trade ${target.tradeId}.` };
});

export const unassignStudent = onCall<{ studentUid: string }>(async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Authentication required.");
  const caller = await getCallerUser(request.auth.uid);
  requireAdmin(caller);
  const studentUid = request.data?.studentUid;
  if (!studentUid || typeof studentUid !== "string" || studentUid.trim().length === 0) {
    throw new HttpsError("invalid-argument", "Student UID is required.");
  }
  const uid = studentUid.trim();
  const resolvedStudentDoc = await resolveStudentDoc(uid);
  const studentRef = adminDb
    .collection("students")
    .doc(resolvedStudentDoc ? resolvedStudentDoc.id : uid);
  let previousTrade = "";
  let previousBatch = "";
  let roll = "";
  await adminDb.runTransaction(async (tx) => {
    const snap = await tx.get(studentRef);
    if (!snap.exists) throw new HttpsError("not-found", "Student not found.");
    const d = snap.data() || {};
    if (!d.tradeId && !d.batchId) {
      throw new HttpsError("failed-precondition", "Student is already unassigned.");
    }
    previousTrade = (d.tradeId as string) || "";
    previousBatch = (d.batchId as string) || "";
    roll = (d.rollNumber as string) || "";
    const now = new Date();
    tx.update(studentRef, { tradeId: "", batchId: "", loginId: null, updatedAt: now });
  });
  await logAudit({
    actorUid: caller.uid,
    targetUid: uid,
    action: AuditAction.STUDENT_UNASSIGNED,
    details: { studentUid: uid, rollNumber: roll, previousTradeId: previousTrade, previousBatchId: previousBatch, assignedBy: caller.uid },
  });
  return { uid, tradeId: "", batchId: "", loginId: null, notice: "Student removed from trade and returned to the unassigned section." };
});

export function parseRollRange(data: { startRoll?: string; endRoll?: string }) {
  const startRaw = String(data?.startRoll || "").trim();
  const endRaw = String(data?.endRoll || "").trim();
  if (!ROLL_NUMERIC_RE.test(startRaw) || !ROLL_NUMERIC_RE.test(endRaw)) {
    throw new HttpsError("invalid-argument", "Roll Number must contain digits only (0–9).");
  }
  const start = BigInt(startRaw);
  const end = BigInt(endRaw);
  if (start > end) {
    throw new HttpsError("invalid-argument", "Starting Roll Number must be less than or equal to Ending Roll Number.");
  }
  return { startRoll: startRaw, endRoll: endRaw, start, end };
}

export function rollInRange(rollNumber: string, start: bigint, end: bigint): boolean {
  const roll = String(rollNumber || "").trim();
  if (!ROLL_NUMERIC_RE.test(roll)) return false;
  const n = BigInt(roll);
  return n >= start && n <= end;
}

async function computeBulkAssignCandidates(start: bigint, end: bigint) {
  const unassignedSnap = await adminDb.collection("students").where("tradeId", "==", "").limit(2000).get();
  const allSnap = await adminDb.collection("students").limit(2000).get();
  const truncated = unassignedSnap.size >= 2000 || allSnap.size >= 2000;
  const matched: Array<{ uid: string; authUid: string; rollNumber: string; name: string }> = [];
  const skipped: Array<{ uid: string; rollNumber: string; reason: string }> = [];
  const unassigned = unassignedSnap.docs.map((d) => ({ id: d.id, data: d.data() || {} }));
  const byRoll = new Map<string, number>();
  for (const s of unassigned) {
    const roll = String(s.data.rollNumber || "").trim();
    if (ROLL_NUMERIC_RE.test(roll) && rollInRange(roll, start, end)) {
      byRoll.set(roll, (byRoll.get(roll) || 0) + 1);
    }
  }
  for (const s of unassigned) {
    const roll = String(s.data.rollNumber || "").trim();
    if (!ROLL_NUMERIC_RE.test(roll)) {
      skipped.push({ uid: s.id, rollNumber: roll, reason: "Roll Number is not numeric-only (legacy record)." });
      continue;
    }
    if (!rollInRange(roll, start, end)) continue;
    if ((byRoll.get(roll) || 0) > 1) {
      skipped.push({ uid: s.id, rollNumber: roll, reason: "Duplicate Roll Number among unassigned students." });
      continue;
    }
    if (s.data.status !== "ACTIVE") {
      skipped.push({ uid: s.id, rollNumber: roll, reason: `Status is ${s.data.status || "unknown"} (only ACTIVE students are assigned).` });
      continue;
    }
    matched.push({
      uid: s.id,
      authUid: (s.data.uid as string) || s.id,
      rollNumber: roll,
      name: (s.data.name as string) || "",
    });
  }
  const unassignedIds = new Set(unassigned.map((s) => s.id));
  for (const d of allSnap.docs) {
    if (unassignedIds.has(d.id)) continue;
    const data = d.data() || {};
    const roll = String(data.rollNumber || "").trim();
    if (rollInRange(roll, start, end)) {
      skipped.push({
        uid: d.id,
        rollNumber: roll,
        reason: `Already assigned to ${data.tradeId || "(trade)"}${data.batchId ? `/${data.batchId}` : ""}.`,
      });
    }
  }
  matched.sort((a, b) => (BigInt(a.rollNumber) < BigInt(b.rollNumber) ? -1 : 1));
  return { matched, skipped, truncated };
}

export interface BulkAssignRequest {
  tradeId: string;
  batchId?: string;
  startRoll: string;
  endRoll: string;
}

export const previewBulkAssignByRollRange = onCall<BulkAssignRequest>(async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Authentication required.");
  const caller = await getCallerUser(request.auth.uid);
  requireAdmin(caller);
  const target = await resolveAssignmentTarget(request.data);
  const range = parseRollRange(request.data);
  const { matched, skipped, truncated } = await computeBulkAssignCandidates(range.start, range.end);
  return {
    tradeId: target.tradeId,
    batchId: target.batchId,
    startRoll: range.startRoll,
    endRoll: range.endRoll,
    matchedCount: matched.length,
    matched,
    skipped,
    truncated,
  };
});

export const assignStudentsByRollRange = onCall<BulkAssignRequest>(async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Authentication required.");
  const caller = await getCallerUser(request.auth.uid);
  requireAdmin(caller);
  const target = await resolveAssignmentTarget(request.data);
  const range = parseRollRange(request.data);
  const { matched, skipped } = await computeBulkAssignCandidates(range.start, range.end);
  const assigned: string[] = [];
  const lateSkipped = [...skipped];
  for (const candidate of matched) {
    const studentRef = adminDb.collection("students").doc(candidate.uid);
    try {
      await adminDb.runTransaction(async (tx) => {
        const snap = await tx.get(studentRef);
        if (!snap.exists) throw new HttpsError("failed-precondition", "Student no longer exists.");
        const d = snap.data() || {};
        if (d.tradeId) {
          throw new HttpsError("failed-precondition", `Already assigned to ${d.tradeId} at confirmation time.`);
        }
        if (!rollInRange(String(d.rollNumber || ""), range.start, range.end)) {
          throw new HttpsError("failed-precondition", "Roll Number no longer in range.");
        }
        const loginId = loginIdForAssignment(String(d.rollNumber || ""), target.tradeId);
        const now = new Date();
        tx.update(studentRef, { tradeId: target.tradeId, batchId: target.batchId, loginId, updatedAt: now });
      });
      // Register the loginId in login_id_registry
      if (candidate.authUid) {
        await registerLoginId(
          loginIdForAssignment(candidate.rollNumber, target.tradeId),
          candidate.authUid,
          "STUDENT",
          (await adminDb.collection("students").doc(candidate.uid).get()).data()?.email || ""
        );
      }
      assigned.push(candidate.uid);
    } catch (err) {
      lateSkipped.push({
        uid: candidate.uid,
        rollNumber: candidate.rollNumber,
        reason: err instanceof Error ? err.message : "Assignment failed.",
      });
    }
  }
  await logAudit({
    actorUid: caller.uid,
    targetUid: target.tradeId,
    action: AuditAction.STUDENT_ASSIGNED,
    details: {
      bulk: true,
      tradeId: target.tradeId,
      batchId: target.batchId,
      startRoll: range.startRoll,
      endRoll: range.endRoll,
      assignedCount: assigned.length,
      skippedCount: lateSkipped.length,
      assignedBy: caller.uid,
    },
  });
  return {
    tradeId: target.tradeId,
    batchId: target.batchId,
    startRoll: range.startRoll,
    endRoll: range.endRoll,
    assignedCount: assigned.length,
    assignedUids: assigned,
    skipped: lateSkipped,
  };
});
