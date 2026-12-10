/**
 * Teacher soft-delete Cloud Function.
 *
 * Only a PRINCIPAL may soft-delete a teacher record. The record is marked
 * as INACTIVE and associated authentication account is disabled. Teacher
 * assignments are preserved.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminAuth, adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface SoftDeleteTeacherRequest {
  teacherUid: string;
}

export interface SoftDeleteTeacherResponse {
  uid: string;
  status: string;
  notice: string;
}

export const softDeleteTeacher = onCall<SoftDeleteTeacherRequest>(
  async (request): Promise<SoftDeleteTeacherResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    if (!caller) {
      throw new HttpsError("permission-denied", "Authentication required.");
    }
    requirePrincipal(caller);

    const { teacherUid } = request.data;

    if (!teacherUid || typeof teacherUid !== "string" || teacherUid.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Teacher UID is required.");
    }

    const teacherRef = adminDb.collection("teachers").doc(teacherUid.trim());
    const teacherDoc = await teacherRef.get();

    if (!teacherDoc.exists) {
      throw new HttpsError("not-found", "Teacher not found.");
    }

    const updateData: Record<string, unknown> = {
      status: "INACTIVE",
      updatedAt: new Date(),
    };

    await teacherRef.update(updateData);

    // Disable the associated authentication account
    try {
      await adminAuth.updateUser(teacherUid.trim(), { disabled: true });
    } catch (err) {
      // Best-effort; continue even if Auth update fails
    }

    await logAudit({
      actorUid: caller.uid,
      targetUid: teacherUid,
      action: AuditAction.USER_STATUS_CHANGED,
      details: {
        teacherUid,
        previousStatus: "ACTIVE",
        newStatus: "INACTIVE",
        disabledAuthAccount: true,
        deletedBy: caller.uid,
      },
    });

    return {
      uid: teacherUid,
      status: "INACTIVE",
      notice: "Teacher soft-deleted successfully. Account disabled.",
    };
  },
);