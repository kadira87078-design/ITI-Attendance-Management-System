/**
 * Permanent teacher deletion Cloud Function (mirror of the server backend's
 * permanentDeleteTeacher — behaviour must stay consistent).
 *
 * Only an ADMIN may permanently delete a teacher, and only when no
 * operational record references them (teacher_assignments,
 * student_addition_requests, attendance_permission_requests). Deletes ONLY
 * the teachers/{uid} and users/{uid} documents and the Firebase Auth
 * account. Historical attendance_records are never touched (a markedBy
 * stamp does not block). Soft-delete/deactivate remains separate.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminAuth, adminDb } from "../utils/admin";
import { getCallerUser, requireAdmin } from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";
import type { ReferenceCounts } from "../trades/permanentDeleteTrade";
import { releaseLoginId } from "../utils/loginIdRegistry";

export interface PermanentDeleteTeacherRequest {
  teacherUid: string;
  loginId?: string;
}

export interface PermanentDeleteTeacherResponse {
  uid: string;
  loginId: string | null;
  deleted: true;
  authAlreadyGone: boolean;
  notice: string;
}

export const TEACHER_REFERENCE_LABELS: Array<[string, string]> = [
  ["teacher_assignments", "teacher assignment(s)"],
  ["student_addition_requests", "student addition request(s)"],
  ["attendance_permission_requests", "attendance permission request(s)"],
];

/** Pure planning helper (exported for tests). */
export function planTeacherPermanentDeletion(input: {
  teacherExists: boolean;
  userExists: boolean;
  authExists: boolean;
  loginId?: string | null;
  expectedLoginId?: string | null;
  fallbackIdentifiers?: Array<string | null | undefined>;
  referenceCounts?: ReferenceCounts;
}): { collectionsToDelete: string[]; loginId: string | null; authOnly: boolean } {
  const expected = String(input.expectedLoginId || "").trim().toUpperCase();
  if (!expected) {
    throw new HttpsError("invalid-argument", "Login ID confirmation is required; deletion refused.");
  }
  const snapshotLogin = input.loginId ? String(input.loginId).trim() : null;
  if (!input.teacherExists && !input.userExists && !input.authExists) {
    throw new HttpsError("not-found", "Teacher not found.");
  }
  const counts = input.referenceCounts || {};
  const blockers = TEACHER_REFERENCE_LABELS
    .map(([collection, label]) => ({ label, count: Number(counts[collection]) || 0 }))
    .filter((b) => b.count > 0);
  if (blockers.length > 0) {
    const summary = blockers.map((b) => `${b.count} ${b.label}`).join(", ");
    throw new HttpsError(
      "failed-precondition",
      `Teacher cannot be permanently deleted because records still reference this teacher: ${summary}. ` +
        "Remove the assignments/requests or deactivate the teacher instead. Historical attendance records are never deleted.",
    );
  }
  if (!input.teacherExists && !input.userExists) {
    return { collectionsToDelete: [], loginId: snapshotLogin, authOnly: true };
  }
  const fallbacks = (input.fallbackIdentifiers || [])
    .map((v) => String(v || "").trim())
    .filter(Boolean);
  if (!snapshotLogin) {
    if (fallbacks.length === 0) {
      throw new HttpsError("invalid-argument", "Teacher Login ID is missing on the record; deletion refused.");
    }
    if (!fallbacks.some((v) => v.toUpperCase() === expected)) {
      throw new HttpsError("invalid-argument", "Confirmation does not match the teacher record; deletion refused.");
    }
  } else if (
    snapshotLogin.toUpperCase() !== expected &&
    !fallbacks.some((v) => v.toUpperCase() === expected)
  ) {
    throw new HttpsError("invalid-argument", "Login ID does not match the teacher record; deletion refused.");
  }
  const collectionsToDelete: string[] = [];
  if (input.teacherExists) collectionsToDelete.push("teachers");
  if (input.userExists) collectionsToDelete.push("users");
  return { collectionsToDelete, loginId: snapshotLogin, authOnly: false };
}

/** Auth removal with user-not-found tolerance (idempotent retry support). */
export async function removeTeacherAuthUser(
  authApi: { deleteUser: (uid: string) => Promise<unknown> },
  uid: string,
): Promise<{ alreadyGone: boolean }> {
  try {
    await authApi.deleteUser(uid);
    return { alreadyGone: false };
  } catch (err) {
    if (err && typeof err === "object" && (err as { code?: string }).code === "auth/user-not-found") {
      return { alreadyGone: true };
    }
    throw err;
  }
}

async function countReferences(collection: string, teacherUid: string): Promise<number> {
  const snap = await adminDb.collection(collection).where("teacherUid", "==", teacherUid).count().get();
  return snap.data().count;
}

export const permanentDeleteTeacher = onCall<PermanentDeleteTeacherRequest>(
  async (request): Promise<PermanentDeleteTeacherResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }
    const caller = await getCallerUser(request.auth.uid);
    requireAdmin(caller);

    const { teacherUid, loginId: expectedLoginId } = request.data || ({} as PermanentDeleteTeacherRequest);
    if (!teacherUid || typeof teacherUid !== "string" || teacherUid.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Teacher UID is required.");
    }
    const trimmedUid = teacherUid.trim();

    const teacherRef = adminDb.collection("teachers").doc(trimmedUid);
    const teacherDoc = await teacherRef.get();
    const snapshotLoginId =
      (teacherDoc.exists && (teacherDoc.data()?.loginId as string)) ||
      (teacherDoc.exists && teacherDoc.data()?.tradeId && teacherDoc.data()?.joiningYear
        ? `${teacherDoc.data()?.tradeId}@${teacherDoc.data()?.joiningYear}`
        : null);

    let authExists = false;
    try {
      await adminAuth.getUser(trimmedUid);
      authExists = true;
    } catch (err) {
      if (!err || (err as { code?: string }).code !== "auth/user-not-found") throw err;
    }

    const referenceCounts: ReferenceCounts = {};
    if (teacherDoc.exists || authExists) {
      for (const [collection] of TEACHER_REFERENCE_LABELS) {
        referenceCounts[collection] = await countReferences(collection, trimmedUid);
      }
    }

    const plan = planTeacherPermanentDeletion({
      teacherExists: teacherDoc.exists,
      userExists: false, // No "users" collection in new architecture
      authExists,
      loginId: snapshotLoginId,
      expectedLoginId,
      fallbackIdentifiers: [teacherDoc.exists ? (teacherDoc.data()?.teacherId as string) : null, teacherDoc.exists ? (teacherDoc.data()?.email as string) : null].filter(Boolean) as string[],
      referenceCounts,
    });

    const batch = adminDb.batch();
    if (plan.collectionsToDelete.includes("teachers")) batch.delete(teacherRef);
    // No "users" collection to delete
    if (plan.loginId) batch.delete(adminDb.collection("login_id_registry").doc(plan.loginId));
    if (plan.collectionsToDelete.length > 0) await batch.commit();

    let authAlreadyGone = false;
    try {
      const removed = await removeTeacherAuthUser(adminAuth, trimmedUid);
      authAlreadyGone = removed.alreadyGone;
    } catch (err) {
      await logAudit({
        actorUid: caller.uid,
        targetUid: trimmedUid,
        action: AuditAction.TEACHER_DELETED,
        details: {
          teacherUid: trimmedUid,
          loginId: plan.loginId,
          tradeId: teacherDoc.exists ? (teacherDoc.data()?.tradeId as string) || "" : "",
          batchId: teacherDoc.exists ? (teacherDoc.data()?.batchId as string) || "" : "",
          partialFailure: "AUTH_DELETE_FAILED",
          deletedBy: caller.uid,
        },
      });
      throw new HttpsError(
        "internal",
        `Teacher records were deleted but the login account could not be removed (uid ${trimmedUid}). Retry the deletion to reconcile.`,
        err as Error,
      );
    }

    await logAudit({
      actorUid: caller.uid,
      targetUid: trimmedUid,
      action: AuditAction.TEACHER_DELETED,
      details: {
        teacherUid: trimmedUid,
        loginId: plan.loginId,
        name: teacherDoc.exists ? (teacherDoc.data()?.name as string) || null : null,
        tradeId: teacherDoc.exists ? (teacherDoc.data()?.tradeId as string) || "" : "",
        batchId: teacherDoc.exists ? (teacherDoc.data()?.batchId as string) || "" : "",
        authAlreadyGone,
        authOnlyReconcile: Boolean(plan.authOnly),
        referenceCounts,
        deletedBy: caller.uid,
      },
    });

    return {
      uid: trimmedUid,
      loginId: plan.loginId,
      deleted: true,
      authAlreadyGone,
      notice: "Teacher permanently deleted. Historical attendance records were preserved.",
    };
  },
);
