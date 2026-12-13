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
import { tradeAssignmentId } from "../utils/scopes";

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

    // Check if already assigned. A deterministic document ID makes the check
    // and the create race-free: two concurrent requests cannot both succeed.
    const assignmentRef = adminDb
      .collection("teacher_assignments")
      .doc(tradeAssignmentId(normalizedTeacherUid, normalizedTradeId));

    const existingDoc = await assignmentRef.get();
    if (existingDoc.exists) {
      throw new HttpsError(
        "already-exists",
        "This teacher is already assigned to this trade.",
      );
    }

    // Create the assignment (deterministic ID used by Firestore rules).
    const now = new Date();
    try {
      await assignmentRef.create({
        teacherUid: normalizedTeacherUid,
        tradeId: normalizedTradeId,
        createdAt: now,
      });
    } catch (err) {
      if ((err as { code?: number | string }).code === 6 || (err as { code?: string }).code === "already-exists") {
        throw new HttpsError(
          "already-exists",
          "This teacher is already assigned to this trade.",
        );
      }
      throw new HttpsError("internal", "Failed to assign the teacher to the trade.", err as Error);
    }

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