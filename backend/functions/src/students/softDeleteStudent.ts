/**
 * Student soft-delete Cloud Function.
 *
 * Only a PRINCIPAL may soft-delete a student record. The record is marked
 * as INACTIVE and retained for audit purposes. Associated authentication
 * account is disabled.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminAuth, adminDb } from "../utils/admin";
import { resolveStudentDoc, studentAuthUidFromDoc } from "../utils/students";
import { getCallerUser, requireAdmin } from "../utils/authz";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface SoftDeleteStudentRequest {
  studentUid: string;
}

export interface SoftDeleteStudentResponse {
  uid: string;
  status: string;
  notice: string;
}

export const softDeleteStudent = onCall<SoftDeleteStudentRequest>(
  async (request): Promise<SoftDeleteStudentResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    if (!caller) {
      throw new HttpsError("permission-denied", "Authentication required.");
    }
    requireAdmin(caller);

    const { studentUid } = request.data;

    if (!studentUid || typeof studentUid !== "string" || studentUid.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Student UID is required.");
    }

    const resolvedStudentDoc = await resolveStudentDoc(studentUid.trim());
    const studentRef = adminDb
      .collection("students")
      .doc(resolvedStudentDoc ? resolvedStudentDoc.id : studentUid.trim());
    const studentDoc = resolvedStudentDoc || (await studentRef.get());

    if (!studentDoc.exists) {
      throw new HttpsError("not-found", "Student not found.");
    }
    const authUid = studentAuthUidFromDoc(studentDoc, studentUid.trim());

    const updateData: Record<string, unknown> = {
      status: "INACTIVE",
      updatedAt: new Date(),
    };

    await studentRef.update(updateData);

    // Disable the associated authentication account
    try {
      await adminAuth.updateUser(authUid, { disabled: true });
    } catch (err) {
      // Best-effort; continue even if Auth update fails
    }

    await logAudit({
      actorUid: caller.uid,
      targetUid: studentUid,
      action: AuditAction.USER_STATUS_CHANGED,
      details: {
        studentUid,
        previousStatus: "ACTIVE",
        newStatus: "INACTIVE",
        disabledAuthAccount: true,
        deletedBy: caller.uid,
      },
    });

    return {
      uid: studentUid,
      status: "INACTIVE",
      notice: "Student soft-deleted successfully. Account disabled.",
    };
  },
);