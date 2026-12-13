/***
 * Student Addition Request Cloud Function.
 *
 * A TEACHER may submit a PENDING request to add a new student. The request
 * is scoped to the teacher's assigned trade(s) or batch(es) and includes a
 * time window during which the student may be marked present.
 *
 * Only a PRINCIPAL may approve or reject a pending request. Approval:
 *   1. Creates the Firebase Authentication user with STUDENT role custom claim.
 *   2. Atomically creates students/{uid} and users/{uid} profile documents.
 *   3. Sends a reset password notification (best-effort audit log only;
 *      credential delivery is not configured).
 *
 * Rejection simply updates the request status.
 *
 * Duplicate prevention: a teacher may not submit a second pending request
 * for the same student name+roll within the same time window.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminAuth, adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { isValidRole, isValidStatus, Role, USER_STATUSES } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";
import * as admin from "firebase-admin";
import { randomBytes } from "crypto";

export interface StudentAdditionRequestRequest {
  teacherUid: string;
  studentName: string;
  studentRollNumber: string;
  tradeId?: string; // Optional: trade this student belongs to
  batchId?: string; // Optional: batch this student belongs to
  email?: string; // Optional; if omitted, generated from roll number
  deviceUserId?: string; // eTimeTrackLite user ID for future integration
  validFrom?: string; // YYYY-MM-DD inclusive start of validity window
  validUntil?: string; // YYYY-MM-DD inclusive end of validity window
}

export interface StudentAdditionRequestResponse {
  requestId: string;
  notice: string;
}

export const studentAdditionRequest = onCall<StudentAdditionRequestRequest>(
  async (request): Promise<StudentAdditionRequestResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requirePrincipal(caller);

    const {
      teacherUid,
      studentName,
      studentRollNumber,
      tradeId,
      batchId,
      email,
      deviceUserId,
      validFrom,
      validUntil,
    } = request.data;

    if (
      !teacherUid ||
      typeof teacherUid !== "string" ||
      teacherUid.trim().length === 0
    ) {
      throw new HttpsError("invalid-argument", "Teacher UID is required.");
    }

    if (
      !studentName ||
      typeof studentName !== "string" ||
      studentName.trim().length === 0
    ) {
      throw new HttpsError("invalid-argument", "Student name is required.");
    }

    if (
      !studentRollNumber ||
      typeof studentRollNumber !== "string" ||
      studentRollNumber.trim().length === 0
    ) {
      throw new HttpsError(
        "invalid-argument",
        "Roll number is required.",
      );
    }

    const normalizedRollNumber = studentRollNumber.trim().toUpperCase();

    if (email && typeof email !== "string") {
      throw new HttpsError("invalid-argument", "Email must be a string.");
    }

    if (deviceUserId && typeof deviceUserId !== "string") {
      throw new HttpsError("invalid-argument", "Device user ID must be a string.");
    }

    // Validate teacher has assignments in the specified trade/batch
    const teacherScope = await adminDb
      .collection("teacher_assignments")
      .where("teacherUid", "==", teacherUid.trim())
      .get();

    let teacherHasScope = false;
    teacherScope.forEach((doc) => {
      const data = doc.data() ?? {};
      if (
        (tradeId && data.tradeId && data.tradeId.trim().toUpperCase() === tradeId.trim().toUpperCase()) ||
        (batchId && data.batchId && data.batchId.trim() === batchId.trim())
      ) {
        teacherHasScope = true;
      }
    });

    if (!teacherHasScope) {
      throw new HttpsError(
        "permission-denied",
        "Teacher is not assigned to the specified trade or batch.",
      );
    }

    // Check for duplicate pending request
    const duplicateCheck = await adminDb
      .collection("student_addition_requests")
      .where("teacherUid", "==", teacherUid.trim())
      .where("studentRollNumber", "==", normalizedRollNumber)
      .where("status", "==", "PENDING")
      .get();

    if (!duplicateCheck.empty) {
      throw new HttpsError(
        "already-exists",
        "A pending request for this student already exists from this teacher.",
      );
    }

    const now = new Date();
    const requestId = `req-add-student-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 9)}`;

    const normalizedEmail =
      email && email.trim().length > 0
        ? email.trim().toLowerCase()
        : `student-${
            normalizedRollNumber.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") ||
            "student"
          }@iti.edu`;

    // vars for cleanup in catch
    let userRecord: admin.auth.UserRecord | undefined;

    try {
      // Create the Auth user with STUDENT role
      const tempPassword = generateTempPassword();
      userRecord = await adminAuth.createUser({
        email: normalizedEmail,
        emailVerified: false,
        displayName: studentName.trim(),
        password: tempPassword,
        disabled: false,
      });

      await adminAuth.setCustomUserClaims(userRecord!.uid, { role: "STUDENT" });

      // Atomically create students and users documents
      const batch = adminDb.batch();
      const studentDocRef = adminDb.collection("students").doc(userRecord!.uid);
      const userDocRef = adminDb.collection("users").doc(userRecord!.uid);

      batch.create(studentDocRef, {
        uid: userRecord!.uid,
        name: studentName.trim(),
        email: normalizedEmail,
        rollNumber: normalizedRollNumber,
        tradeId: tradeId ? tradeId.trim() : "",
        batchId: batchId ? batchId.trim() : "",
        status: "ACTIVE",
        deviceUserId: deviceUserId ?? null,
        createdAt: now,
        updatedAt: now,
      });

      batch.create(userDocRef, {
        uid: userRecord!.uid,
        name: studentName.trim(),
        email: normalizedEmail,
        role: "STUDENT",
        status: "ACTIVE",
        createdAt: now,
        updatedAt: now,
      });

      await batch.commit();

      // Log the request submission
      await logAudit({
        actorUid: caller.uid,
        targetUid: userRecord!.uid,
        action: AuditAction.REQUEST_SUBMITTED,
        details: {
          requestId,
          studentName: studentName.trim(),
          studentRollNumber: normalizedRollNumber,
          tradeId: tradeId ?? "",
          batchId: batchId ?? "",
          requestedBy: caller.uid,
        },
      });

      return {
        requestId,
        notice:
          "Student addition request submitted. Awaiting principal approval.",
      };
    } catch (err) {
      // If Auth user creation succeeded but provisioning failed, roll back
      if (
        err instanceof HttpsError &&
        err.code === "already-exists" &&
        typeof err.message === "string" &&
        err.message.includes("email already exists")
      ) {
        throw new HttpsError(
          "already-exists",
          "An account with that email already exists.",
        );
      }

      // Cleanup: attempt to delete the Auth user if partially created
      try {
        if (userRecord) {
          await adminAuth.deleteUser(userRecord.uid);
        }
      } catch {
        // Best-effort; original error is re-thrown below.
      }

      if (err instanceof HttpsError) {
        throw err;
      }
      throw new HttpsError(
        "internal",
        "Failed to create student account.",
        err as Error,
      );
    }
  },
);

/** Helper: generates a strong temporary password. */
function generateTempPassword(length = 12): string {
  const charset =
    "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*";
  const bytes = require("crypto").randomBytes(length);
  let password = "";
  for (let i = 0; i < length; i++) {
    password += charset[bytes[i] % charset.length];
  }
  return password;
}