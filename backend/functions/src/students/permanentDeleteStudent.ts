/**
 * Permanent student deletion Cloud Function (mirror of the server
 * backend's permanentDeleteStudent — behaviour must stay consistent).
 *
 * Only an ADMIN may permanently delete a student. This removes ONLY:
 * - the students/{uid} document
 * - the users/{uid} document
 * - the Firebase Auth account
 *
 * Historical attendance_records documents (including snapshots) are NEVER
 * touched, so reports continue to work after deletion.
 *
 * Order is deliberate: Firestore documents first, then Auth. If Auth
 * removal fails, the deletion is reported as partial (audit entry with
 * partialFailure=AUTH_DELETE_FAILED) and the call fails, so the caller
 * knows reconciliation is needed. Retrying is idempotent: with the
 * Firestore documents gone it skips straight to Auth removal.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminAuth, adminDb } from "../utils/admin";
import { resolveStudentDoc, studentAuthUidFromDoc } from "../utils/students";
import { getCallerUser, requireAdmin } from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface PermanentDeleteStudentRequest {
  studentUid: string;
  rollNumber?: string;
}

export interface PermanentDeleteStudentResponse {
  uid: string;
  rollNumber: string | null;
  deleted: true;
  authAlreadyGone: boolean;
  notice: string;
}

// Pure planning helper (exported for tests): selects the documents to
// delete by verified existence and enforces the optional roll guard.
// Attendance collections are deliberately never part of the plan.
export function planStudentPermanentDeletion(input: {
  studentExists: boolean;
  userExists: boolean;
  rollNumber?: string | null;
  expectedRollNumber?: string | null;
}): { collectionsToDelete: string[]; rollNumber: string | null } {
  if (!input.studentExists && !input.userExists) {
    throw new HttpsError("not-found", "Student not found.");
  }
  const snapshotRoll = input.rollNumber ? String(input.rollNumber).trim() : null;
  if (
    input.expectedRollNumber !== undefined &&
    input.expectedRollNumber !== null &&
    String(input.expectedRollNumber).trim() !== ""
  ) {
    const expected = String(input.expectedRollNumber).trim().toUpperCase();
    if (snapshotRoll && snapshotRoll.toUpperCase() !== expected) {
      throw new HttpsError(
        "invalid-argument",
        "Roll number does not match the student record; deletion refused.",
      );
    }
  }
  const collectionsToDelete: string[] = [];
  if (input.studentExists) collectionsToDelete.push("students");
  if (input.userExists) collectionsToDelete.push("users");
  return { collectionsToDelete, rollNumber: snapshotRoll };
}

// Auth removal with user-not-found tolerance (idempotent retry support).
export async function removeStudentAuthUser(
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

export const permanentDeleteStudent = onCall<PermanentDeleteStudentRequest>(
  async (request): Promise<PermanentDeleteStudentResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requireAdmin(caller);

    const { studentUid, rollNumber: expectedRollNumber } = request.data || ({} as PermanentDeleteStudentRequest);
    if (!studentUid || typeof studentUid !== "string" || studentUid.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Student UID is required.");
    }
    const trimmedUid = studentUid.trim();

    const resolvedStudentDoc = await resolveStudentDoc(trimmedUid);
    const studentRef = adminDb
      .collection("students")
      .doc(resolvedStudentDoc ? resolvedStudentDoc.id : trimmedUid);
    const studentDoc = resolvedStudentDoc || (await studentRef.get());
    const authUid = studentAuthUidFromDoc(studentDoc, trimmedUid);
    const userRef = adminDb.collection("users").doc(authUid);
    const userDoc = await userRef.get();
    const snapshot =
      (studentDoc.exists && studentDoc.data()) || (userDoc.exists && userDoc.data()) || {};

    const plan = planStudentPermanentDeletion({
      studentExists: studentDoc.exists,
      userExists: userDoc.exists,
      rollNumber: (snapshot as Record<string, unknown>).rollNumber as string | undefined,
      expectedRollNumber,
    });

    const batch = adminDb.batch();
    if (plan.collectionsToDelete.includes("students")) batch.delete(studentRef);
    if (plan.collectionsToDelete.includes("users")) batch.delete(userRef);
    if (plan.collectionsToDelete.length > 0) await batch.commit();

    let authAlreadyGone = false;
    try {
      const removed = await removeStudentAuthUser(adminAuth, authUid);
      authAlreadyGone = removed.alreadyGone;
    } catch (err) {
      await logAudit({
        actorUid: caller.uid,
        targetUid: trimmedUid,
        action: AuditAction.STUDENT_DELETED,
        details: {
          studentUid: trimmedUid,
          rollNumber: plan.rollNumber,
          tradeId: (snapshot as Record<string, unknown>).tradeId || "",
          batchId: (snapshot as Record<string, unknown>).batchId || "",
          partialFailure: "AUTH_DELETE_FAILED",
          deletedBy: caller.uid,
        },
      });
      throw new HttpsError(
        "internal",
        `Student records were deleted but the login account could not be removed (uid ${trimmedUid}). Retry the deletion to reconcile.`,
        err as Error,
      );
    }

    await logAudit({
      actorUid: caller.uid,
      targetUid: trimmedUid,
      action: AuditAction.STUDENT_DELETED,
      details: {
        studentUid: trimmedUid,
        rollNumber: plan.rollNumber,
        name: (snapshot as Record<string, unknown>).name || null,
        tradeId: (snapshot as Record<string, unknown>).tradeId || "",
        batchId: (snapshot as Record<string, unknown>).batchId || "",
        authAlreadyGone,
        deletedBy: caller.uid,
      },
    });

    return {
      uid: trimmedUid,
      rollNumber: plan.rollNumber,
      deleted: true,
      authAlreadyGone,
      notice: "Student permanently deleted. Historical attendance records were preserved.",
    };
  },
);
