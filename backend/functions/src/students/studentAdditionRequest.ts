/**
 * Student Addition Request Cloud Function (mirror of the server backend's
 * studentAdditionRequest — behaviour must stay consistent).
 *
 * Submission only: creates a PENDING student_addition_requests document.
 * Approval/rejection happens exclusively on the trusted server backend
 * (approveStudentAdditionRequest / rejectStudentAdditionRequest, ADMIN
 * only), which provisions the student at approval time. This function
 * never creates Auth or Firestore student records.
 *
 * Authorization (mirroring the server backend):
 * - TEACHER submits for themselves (teacherUid is forced to the caller).
 * - ADMIN submits on behalf of a teacher (teacherUid required).
 * - PRINCIPAL is read-only and may not submit.
 *
 * Duplicate prevention: a teacher may not submit a second pending
 * request for the same roll number.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requireAdminOrTeacher } from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface StudentAdditionRequestRequest {
  teacherUid?: string;
  studentName: string;
  studentRollNumber: string;
  tradeId?: string;
  batchId?: string;
  email?: string;
  username?: string;
  deviceUserId?: string;
  validFrom?: string;
  validUntil?: string;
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
    requireAdminOrTeacher(caller);

    const {
      teacherUid,
      studentName,
      studentRollNumber,
      tradeId,
      batchId,
      email,
      username,
      deviceUserId,
      validFrom,
      validUntil,
    } = request.data;

    // A TEACHER always submits as themselves; an ADMIN specifies the
    // teacher on whose behalf the request is submitted (mirrors server).
    let effectiveTeacherUid: string;
    if (caller.role === "TEACHER") {
      effectiveTeacherUid = caller.uid;
    } else {
      if (!teacherUid || typeof teacherUid !== "string" || teacherUid.trim().length === 0) {
        throw new HttpsError("invalid-argument", "Teacher UID is required.");
      }
      effectiveTeacherUid = teacherUid.trim();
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
      .where("teacherUid", "==", effectiveTeacherUid)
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
      .where("teacherUid", "==", effectiveTeacherUid)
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

    await adminDb.collection("student_addition_requests").doc(requestId).set({
      requestId,
      teacherUid: effectiveTeacherUid,
      studentName: studentName.trim(),
      studentRollNumber: normalizedRollNumber,
      tradeId: tradeId ? tradeId.trim() : "",
      batchId: batchId ? batchId.trim() : "",
      email: normalizedEmail,
      username: username && typeof username === "string" ? username.trim() : "",
      deviceUserId: deviceUserId ?? null,
      validFrom: validFrom ?? "",
      validUntil: validUntil ?? "",
      status: "PENDING",
      createdAt: now,
      createdBy: caller.uid,
      requestedBy: caller.uid,
    });

    await logAudit({
      actorUid: caller.uid,
      targetUid: requestId,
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
      notice: "Student addition request submitted. Awaiting Administrator approval.",
    };
  },
);
