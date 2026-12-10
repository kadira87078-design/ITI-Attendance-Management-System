/**
 * Assign a teacher to a trade.
 *
 * Only a PRINCIPAL may assign teachers to trades. This determines which
 * students (by trade) a teacher can access.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface AssignTeacherToTradeRequest {
  teacherUid: string;
  tradeId: string;
}

export interface AssignTeacherToTradeResponse {
  tradeId: string;
  teacherUid: string;
  notice: string;
}

export const assignTeacherToTrade = onCall<AssignTeacherToTradeRequest>(
  async (request): Promise<AssignTeacherToTradeResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requirePrincipal(caller);

    const { teacherUid, tradeId } = request.data;

    if (!teacherUid || typeof teacherUid !== "string" || teacherUid.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Teacher UID is required.");
    }

    if (!tradeId || typeof tradeId !== "string" || tradeId.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Trade ID is required.");
    }

    const normalizedTradeId = tradeId.trim().toUpperCase();
    const normalizedTeacherUid = teacherUid.trim();

    // Validate that the trade exists
    const tradeDoc = await adminDb.collection("trades").doc(normalizedTradeId).get();
    if (!tradeDoc.exists) {
      throw new HttpsError("not-found", "Trade not found.");
    }

    // Validate that the teacher exists
    const teacherDoc = await adminDb.collection("teachers").doc(normalizedTeacherUid).get();
    if (!teacherDoc.exists) {
      throw new HttpsError("not-found", "Teacher not found.");
    }

    // Check if already assigned
    const assignmentRef = adminDb.collection("teacher_assignments");
    const existingSnapshot = await assignmentRef
      .where("teacherUid", "==", normalizedTeacherUid)
      .where("tradeId", "==", normalizedTradeId)
      .get();

    if (!existingSnapshot.empty) {
      throw new HttpsError(
        "already-exists",
        "This teacher is already assigned to this trade.",
      );
    }

    // Check if the teacher is already assigned to a different trade with the same ID
    const allAssignmentsSnapshot = await assignmentRef
      .where("teacherUid", "==", normalizedTeacherUid)
      .get();

    // We'll just add the new assignment; duplicates are prevented by the check above

    // Create the assignment
    const now = new Date();
    await assignmentRef.add({
      teacherUid: normalizedTeacherUid,
      tradeId: normalizedTradeId,
      createdAt: now,
    });

    // Update the teacher's tradeId in their profile
    await adminDb.collection("teachers").doc(normalizedTeacherUid).update({
      tradeId: normalizedTradeId,
    });

    await logAudit({
      actorUid: caller.uid,
      targetUid: `${normalizedTeacherUid}-${normalizedTradeId}`,
      action: AuditAction.ROLE_ASSIGNED,
      details: {
        teacherUid: normalizedTeacherUid,
        tradeId: normalizedTradeId,
        assignedBy: caller.uid,
      },
    });

    return {
      tradeId: normalizedTradeId,
      teacherUid: normalizedTeacherUid,
      notice: "Teacher assigned to trade successfully.",
    };
  },
);