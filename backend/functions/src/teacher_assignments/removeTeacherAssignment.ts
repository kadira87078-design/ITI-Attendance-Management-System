/**
 * Remove a teacher's assignment to a trade or batch.
 *
 * Only a PRINCIPAL may remove teacher assignments.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface RemoveTeacherAssignmentRequest {
  teacherUid: string;
  tradeId?: string;
  batchId?: string;
}

export interface RemoveTeacherAssignmentResponse {
  success: boolean;
  message: string;
}

export const removeTeacherAssignment = onCall<RemoveTeacherAssignmentRequest>(
  async (request): Promise<RemoveTeacherAssignmentResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requirePrincipal(caller);

    const { teacherUid, tradeId, batchId } = request.data;

    if (!teacherUid || typeof teacherUid !== "string" || teacherUid.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Teacher UID is required.");
    }

    const normalizedTeacherUid = teacherUid.trim();
    const now = new Date();

    // Determine which assignment(s) to remove
    const assignmentRef = adminDb.collection("teacher_assignments");

    if (tradeId && tradeId.trim().length > 0) {
      const normalizedTradeId = tradeId.trim().toUpperCase();
      const existingSnapshot = await assignmentRef
        .where("teacherUid", "==", normalizedTeacherUid)
        .where("tradeId", "==", normalizedTradeId)
        .get();

      if (!existingSnapshot.empty) {
        await existingSnapshot.docs[0].ref.delete();
        // Remove tradeId from teacher profile
        await adminDb.collection("teachers").doc(normalizedTeacherUid).update({
          tradeId: "",
        });
        await logAudit({
          actorUid: caller.uid,
          targetUid: `${normalizedTeacherUid}-${normalizedTradeId}`,
          action: AuditAction.ROLE_ASSIGNED,
          details: {
            teacherUid: normalizedTeacherUid,
            tradeId: normalizedTradeId,
            removedBy: caller.uid,
            action: "ASSIGNMENT_REMOVED",
          },
        });
      }
    }

    if (batchId && batchId.trim().length > 0) {
      const normalizedBatchId = batchId.trim();
      const existingSnapshot = await assignmentRef
        .where("teacherUid", "==", normalizedTeacherUid)
        .where("batchId", "==", normalizedBatchId)
        .get();

      if (!existingSnapshot.empty) {
        await existingSnapshot.docs[0].ref.delete();
        // Remove batchId from teacher profile
        await adminDb.collection("teachers").doc(normalizedTeacherUid).update({
          batchId: "",
        });
        await logAudit({
          actorUid: caller.uid,
          targetUid: `${normalizedTeacherUid}-${normalizedBatchId}`,
          action: AuditAction.ROLE_ASSIGNED,
          details: {
            teacherUid: normalizedTeacherUid,
            batchId: normalizedBatchId,
            removedBy: caller.uid,
            action: "ASSIGNMENT_REMOVED",
          },
        });
      }
    }

    // If both trade and batch were specified and neither was found, throw error
    const tradeSpecified = tradeId && tradeId.trim().length > 0;
    const batchSpecified = batchId && batchId.trim().length > 0;

    if (!tradeSpecified && !batchSpecified) {
      throw new HttpsError(
        "invalid-argument",
        "Either tradeId or batchId must be provided.",
      );
    }

    return {
      success: true,
      message: "Teacher assignment(s) removed successfully.",
    };
  },
);