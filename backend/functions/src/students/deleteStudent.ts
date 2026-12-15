/**
 * Student hard-delete Cloud Function.
 *
 * Only a PRINCIPAL may hard-delete a student record. This permanently removes:
 * - Student document from Firestore
 * - User document from Firestore
 * - Authentication account
 * - All attendance records for this student
 * - Device registrations/sessions for this student
 *
 * This operation is irreversible.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminAuth, adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface DeleteStudentRequest {
  studentUid: string;
}

export interface DeleteStudentResponse {
  uid: string;
  notice: string;
}

export const deleteStudent = onCall<DeleteStudentRequest>(
  async (request): Promise<DeleteStudentResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    if (!caller) {
      throw new HttpsError("permission-denied", "Authentication required.");
    }
    requirePrincipal(caller);

    const { studentUid } = request.data;

    if (!studentUid || typeof studentUid !== "string" || studentUid.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Student UID is required.");
    }

    const trimmedUid = studentUid.trim();

    const studentRef = adminDb.collection("students").doc(trimmedUid);
    const studentDoc = await studentRef.get();

    if (!studentDoc.exists) {
      throw new HttpsError("not-found", "Student not found.");
    }

    // Delete every document keyed to this student (Firestore batches are
    // capped at 500 writes, so commit in chunks).
    const deleteByStudentUid = async (collection: string) => {
      const snapshot = await adminDb
        .collection(collection)
        .where("studentUid", "==", trimmedUid)
        .get();
      for (let i = 0; i < snapshot.docs.length; i += 450) {
        const batch = adminDb.batch();
        snapshot.docs.slice(i, i + 450).forEach((doc) => batch.delete(doc.ref));
        await batch.commit();
      }
    };

    await deleteByStudentUid("attendance_records");
    await deleteByStudentUid("device_registrations");
    await deleteByStudentUid("device_sessions");

    // Delete student document
    await studentRef.delete();

    // Delete user document
    const userRef = adminDb.collection("users").doc(trimmedUid);
    await userRef.delete();

    // Delete the authentication account
    try {
      await adminAuth.deleteUser(trimmedUid);
    } catch (err) {
      // If the auth account was already deleted, continue
      if ((err as any).code !== "auth/user-not-found") {
        throw err;
      }
    }

    await logAudit({
      actorUid: caller.uid,
      targetUid: trimmedUid,
      action: AuditAction.USER_DELETED,
      details: {
        studentUid: trimmedUid,
        deletedBy: caller.uid,
      },
    });

    return {
      uid: trimmedUid,
      notice: "Student permanently deleted. All associated data removed.",
    };
  },
);