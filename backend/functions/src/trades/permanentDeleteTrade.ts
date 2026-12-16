/**
 * Permanent trade deletion Cloud Function (mirror of the server backend's
 * permanentDeleteTrade — behaviour must stay consistent).
 *
 * Only an ADMIN may permanently delete a trade, and only when NO record
 * references it: batches, students, teachers, teacher_assignments,
 * student_addition_requests, and historical attendance_records all block
 * deletion with an explanatory error. Attendance is never deleted or
 * rewritten. Deactivation (updateTrade status INACTIVE) remains the
 * separate, reversible action.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requireAdmin } from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface PermanentDeleteTradeRequest {
  tradeId: string;
  expectedTradeCode?: string;
}

export interface PermanentDeleteTradeResponse {
  tradeId: string;
  code: string;
  name: string;
  deleted: true;
  notice: string;
}

export type ReferenceCounts = Record<string, number>;

export const TRADE_REFERENCE_LABELS: Array<[string, string]> = [
  ["batches", "batch record(s)"],
  ["students", "student(s)"],
  ["teachers", "teacher(s)"],
  ["teacher_assignments", "teacher assignment(s)"],
  ["student_addition_requests", "student addition request(s)"],
  ["attendance_records", "historical attendance record(s)"],
];

/** Pure planning helper (exported for tests). */
export function planTradePermanentDeletion(input: {
  tradeExists: boolean;
  tradeCode?: string | null;
  expectedTradeCode?: string | null;
  referenceCounts?: ReferenceCounts;
}): { collectionsToDelete: string[]; tradeId: string } {
  if (!input.tradeExists) {
    throw new HttpsError("not-found", "Trade not found.");
  }
  const tradeCode = String(input.tradeCode || "").trim().toUpperCase();
  const expected = String(input.expectedTradeCode || "").trim().toUpperCase();
  if (!expected) {
    throw new HttpsError("invalid-argument", "Trade code confirmation is required; deletion refused.");
  }
  if (expected !== tradeCode) {
    throw new HttpsError("invalid-argument", "Trade code does not match the trade record; deletion refused.");
  }
  const counts = input.referenceCounts || {};
  const blockers = TRADE_REFERENCE_LABELS
    .map(([collection, label]) => ({ label, count: Number(counts[collection]) || 0 }))
    .filter((b) => b.count > 0);
  if (blockers.length > 0) {
    const summary = blockers.map((b) => `${b.count} ${b.label}`).join(", ");
    throw new HttpsError(
      "failed-precondition",
      `Trade ${tradeCode} cannot be permanently deleted because it is still referenced by ${summary}. ` +
        "Deactivate the trade instead. Historical attendance records are never deleted.",
    );
  }
  return { collectionsToDelete: ["trades"], tradeId: tradeCode };
}

async function countReferences(collection: string, tradeCode: string): Promise<number> {
  const snap = await adminDb.collection(collection).where("tradeId", "==", tradeCode).count().get();
  return snap.data().count;
}

export const permanentDeleteTrade = onCall<PermanentDeleteTradeRequest>(
  async (request): Promise<PermanentDeleteTradeResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }
    const caller = await getCallerUser(request.auth.uid);
    requireAdmin(caller);

    const { tradeId, expectedTradeCode } = request.data || ({} as PermanentDeleteTradeRequest);
    if (!tradeId || typeof tradeId !== "string" || tradeId.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Trade ID is required.");
    }
    const normalizedTradeId = tradeId.trim().toUpperCase();
    const tradeRef = adminDb.collection("trades").doc(normalizedTradeId);
    const tradeDoc = await tradeRef.get();
    const tradeData = tradeDoc.exists ? (tradeDoc.data() as Record<string, unknown>) : {};

    const referenceCounts: ReferenceCounts = {};
    if (tradeDoc.exists) {
      for (const [collection] of TRADE_REFERENCE_LABELS) {
        referenceCounts[collection] = await countReferences(collection, normalizedTradeId);
      }
    }

    const plan = planTradePermanentDeletion({
      tradeExists: tradeDoc.exists,
      tradeCode: (tradeData.code as string) || normalizedTradeId,
      expectedTradeCode,
      referenceCounts,
    });

    await tradeRef.delete();

    await logAudit({
      actorUid: caller.uid,
      targetUid: plan.tradeId,
      action: AuditAction.TRADE_DELETED,
      details: {
        tradeId: plan.tradeId,
        tradeCode: (tradeData.code as string) || plan.tradeId,
        name: (tradeData.name as string) || null,
        status: (tradeData.status as string) || null,
        referenceCounts,
        deletedBy: caller.uid,
      },
    });

    return {
      tradeId: plan.tradeId,
      code: (tradeData.code as string) || plan.tradeId,
      name: (tradeData.name as string) || "",
      deleted: true,
      notice: "Trade permanently deleted. No records referenced this trade, and no historical attendance was modified.",
    };
  },
);
