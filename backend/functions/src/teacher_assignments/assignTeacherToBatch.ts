/**
 * Assign a teacher to a batch.
 *
 * Only a PRINCIPAL may assign teachers to batches.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";
import { batchAssignmentId } from "../utils/scopes";

export interface AssignTeacherToBatchRequest {
  teacherUid: string;
  batchId: string;
}

export interface AssignTeacherToBatchResponse {
  batchId: string;
  teacherUid: string;
  notice: string;
}

export const assignTeacherToBatch = onCall<AssignTeacherToBatchRequest>(
  async (request): Promise<AssignTeacherToBatchResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requirePrincipal(caller);

    const { teacherUid, batchId } = request.data;

    if (!teacherUid || typeof teacherUid !== "string" || teacherUid.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Teacher UID is required.");
    }

    if (!batchId || typeof batchId !== "string" || batchId.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Batch ID is required.");
    }

    const normalizedTeacherUid = teacherUid.trim();
    const normalizedBatchId = batchId.trim();

    // Validate that the batch exists
    const batchDoc = await adminDb.collection("batches").doc(normalizedBatchId).get();
    if (!batchDoc.exists) {
      throw new HttpsError("not-found", "Batch not found.");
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
      .doc(batchAssignmentId(normalizedTeacherUid, normalizedBatchId));

    const existingDoc = await assignmentRef.get();
    if (existingDoc.exists) {
      throw new HttpsError(
        "already-exists",
        "This teacher is already assigned to this batch.",
      );
    }

    // Create the assignment (deterministic ID used by Firestore rules).
    const now = new Date();
    try {
      await assignmentRef.create({
        teacherUid: normalizedTeacherUid,
        batchId: normalizedBatchId,
        createdAt: now,
      });
    } catch (err) {
      if ((err as { code?: number | string }).code === 6 || (err as { code?: string }).code === "already-exists") {
        throw new HttpsError(
          "already-exists",
          "This teacher is already assigned to this batch.",
        );
      }
      throw new HttpsError("internal", "Failed to assign the teacher to the batch.", err as Error);
    }

    // Update the teacher's batchId in their profile
    await adminDb.collection("teachers").doc(normalizedTeacherUid).update({
      batchId: normalizedBatchId,
    });

    await logAudit({
      actorUid: caller.uid,
      targetUid: `${normalizedTeacherUid}-${normalizedBatchId}`,
      action: AuditAction.ROLE_ASSIGNED,
      details: {
        teacherUid: normalizedTeacherUid,
        batchId: normalizedBatchId,
        assignedBy: caller.uid,
      },
    });

    return {
      batchId: normalizedBatchId,
      teacherUid: normalizedTeacherUid,
      notice: "Teacher assigned to batch successfully.",
    };
  },
);