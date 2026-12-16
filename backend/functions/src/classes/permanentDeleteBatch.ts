/**
 * Permanent batch deletion Cloud Function (mirror of the server backend's
 * permanentDeleteBatch — behaviour must stay consistent).
 *
 * Only an ADMIN may permanently delete a batch, and only when NO record
 * references it: students, teachers, teacher_assignments,
 * student_addition_requests, and historical attendance_records all block
 * deletion with an explanatory error. Attendance is never deleted or
 * rewritten. Deactivation (updateBatch status INACTIVE) remains the
 * separate, reversible action.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requireAdmin } from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";
import type { ReferenceCounts } from "../trades/permanentDeleteTrade";

export interface PermanentDeleteBatchRequest {
  batchId: string;
  expectedBatchId?: string;
}

export interface PermanentDeleteBatchResponse {
  batchId: string;
  name: string;
  deleted: true;
  notice: string;
}

export const BATCH_REFERENCE_LABELS: Array<[string, string]> = [
  ["students", "student(s)"],
  ["teachers", "teacher(s)"],
  ["teacher_assignments", "teacher assignment(s)"],
  ["student_addition_requests", "student addition request(s)"],
  ["attendance_records", "historical attendance record(s)"],
];

/** Pure planning helper (exported for tests). */
export function planBatchPermanentDeletion(input: {
  batchExists: boolean;
  batchId?: string | null;
  expectedBatchId?: string | null;
  referenceCounts?: ReferenceCounts;
}): { collectionsToDelete: string[]; batchId: string } {
  if (!input.batchExists) {
    throw new HttpsError("not-found", "Batch not found.");
  }
  const batchId = String(input.batchId || "").trim();
  const expected = String(input.expectedBatchId || "").trim();
  if (!expected) {
    throw new HttpsError("invalid-argument", "Batch ID confirmation is required; deletion refused.");
  }
  if (expected !== batchId) {
    throw new HttpsError("invalid-argument", "Batch ID does not match the batch record; deletion refused.");
  }
  const counts = input.referenceCounts || {};
  const blockers = BATCH_REFERENCE_LABELS
    .map(([collection, label]) => ({ label, count: Number(counts[collection]) || 0 }))
    .filter((b) => b.count > 0);
  if (blockers.length > 0) {
    const summary = blockers.map((b) => `${b.count} ${b.label}`).join(", ");
    throw new HttpsError(
      "failed-precondition",
      `Batch ${batchId} cannot be permanently deleted because it is still referenced by ${summary}. ` +
        "Deactivate the batch instead. Historical attendance records are never deleted.",
    );
  }
  return { collectionsToDelete: ["batches"], batchId };
}

async function countReferences(collection: string, batchId: string): Promise<number> {
  const snap = await adminDb.collection(collection).where("batchId", "==", batchId).count().get();
  return snap.data().count;
}

export const permanentDeleteBatch = onCall<PermanentDeleteBatchRequest>(
  async (request): Promise<PermanentDeleteBatchResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }
    const caller = await getCallerUser(request.auth.uid);
    requireAdmin(caller);

    const { batchId, expectedBatchId } = request.data || ({} as PermanentDeleteBatchRequest);
    if (!batchId || typeof batchId !== "string" || batchId.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Batch ID is required.");
    }
    const normalizedBatchId = batchId.trim();
    const batchRef = adminDb.collection("batches").doc(normalizedBatchId);
    const batchDoc = await batchRef.get();
    const batchData = batchDoc.exists ? (batchDoc.data() as Record<string, unknown>) : {};

    const referenceCounts: ReferenceCounts = {};
    if (batchDoc.exists) {
      for (const [collection] of BATCH_REFERENCE_LABELS) {
        referenceCounts[collection] = await countReferences(collection, normalizedBatchId);
      }
    }

    const plan = planBatchPermanentDeletion({
      batchExists: batchDoc.exists,
      batchId: normalizedBatchId,
      expectedBatchId,
      referenceCounts,
    });

    await batchRef.delete();

    await logAudit({
      actorUid: caller.uid,
      targetUid: plan.batchId,
      action: AuditAction.BATCH_DELETED,
      details: {
        batchId: plan.batchId,
        name: (batchData.name as string) || null,
        tradeId: (batchData.tradeId as string) || null,
        academicYear: (batchData.academicYear as string) || null,
        status: (batchData.status as string) || null,
        referenceCounts,
        deletedBy: caller.uid,
      },
    });

    return {
      batchId: plan.batchId,
      name: (batchData.name as string) || "",
      deleted: true,
      notice: "Batch permanently deleted. No records referenced this batch, and no historical attendance was modified.",
    };
  },
);
