/**
 * Teacher assignment Cloud Function.
 *
 * Allows a PRINCIPAL to assign a teacher to a class group by
 * updating the `class_groups/{classGroupId}` document with `teacherUid`.
 *
 * Authorization:
 *   - PRINCIPAL: may assign teachers.
 *   - The target user must exist with role TEACHER.
 *   - A user cannot assign themselves (role assignment is done via
 *     auth/assignRole; this function only links a teacher to a class group).
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminAuth, adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { hasPermission } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface AssignTeacherRequest {
  classGroupId: string;
  teacherUid: string;
}

export interface AssignTeacherResponse {
  classGroupId: string;
  teacherUid: string;
  teacherName: string | null;
}

export const assignTeacher = onCall<AssignTeacherRequest>(
  async (request): Promise<AssignTeacherResponse> => {
    // ------------------------------------------------------------------
    // 1. Authenticate and authorize the caller.
    // ------------------------------------------------------------------
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requirePrincipal(caller);

    if (!hasPermission(caller.role, "users:assign-teacher")) {
      throw new HttpsError("permission-denied", "Insufficient permissions to assign teachers.");
    }

    // ------------------------------------------------------------------
    // 2. Validate input.
    // ------------------------------------------------------------------
    const { classGroupId, teacherUid } = request.data;

    if (!classGroupId || typeof classGroupId !== "string" || classGroupId.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Class group ID is required.");
    }
    if (!teacherUid || typeof teacherUid !== "string" || teacherUid.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Teacher UID is required.");
    }

    const normalizedClassGroupId = classGroupId.trim();
    const normalizedTeacherUid = teacherUid.trim();

    // ------------------------------------------------------------------
    // 3. Validate the target teacher.
    // ------------------------------------------------------------------
    let teacherAuthUser: admin.auth.UserRecord;
    try {
      teacherAuthUser = await adminAuth.getUser(normalizedTeacherUid);
    } catch (err) {
      const authErr = err as { code?: string };
      if (authErr.code === "auth/user-not-found") {
        throw new HttpsError("not-found", "Teacher account does not exist.");
      }
      throw new HttpsError("internal", "Failed to look up the teacher account.");
    }

    if ((teacherAuthUser.customClaims?.role as string | undefined) !== "TEACHER") {
      const teacherDoc = await adminDb.collection("users").doc(normalizedTeacherUid).get();
      const docRole = teacherDoc.exists ? (teacherDoc.data()?.role as string | undefined) : undefined;
      if (docRole !== "TEACHER") {
        throw new HttpsError("invalid-argument", "The target user is not a TEACHER.");
      }
    }

    // ------------------------------------------------------------------
    // 4. Update the class group document.
    // ------------------------------------------------------------------
    const classGroupRef = adminDb.collection("class_groups").doc(normalizedClassGroupId);
    const classGroupDoc = await classGroupRef.get();

    const now = new Date();
    const updateData = {
      teacherUid: normalizedTeacherUid,
      updatedAt: now,
    };

    if (!classGroupDoc.exists) {
      await classGroupRef.set({
        classGroupId: normalizedClassGroupId,
        ...updateData,
        createdAt: now,
      });
    } else {
      await classGroupRef.update(updateData);
    }

    const teacherName = teacherAuthUser.displayName ?? null;

    // ------------------------------------------------------------------
    // 5. Audit log.
    // ------------------------------------------------------------------
    await logAudit({
      actorUid: caller.uid,
      targetUid: normalizedTeacherUid,
      action: AuditAction.TEACHER_ASSIGNED,
      details: {
        classGroupId: normalizedClassGroupId,
        teacherUid: normalizedTeacherUid,
        assignedBy: caller.uid,
      },
    });

    return {
      classGroupId: normalizedClassGroupId,
      teacherUid: normalizedTeacherUid,
      teacherName,
    };
  },
);
