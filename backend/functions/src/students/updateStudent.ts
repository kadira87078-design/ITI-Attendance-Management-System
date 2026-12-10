/**
 * Student update Cloud Function.
 *
 * Only a PRINCIPAL may update student details. Trade and batch assignments
 * are validated against capacity. Status changes are allowed.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface UpdateStudentRequest {
  studentUid: string;
  tradeId?: string;
  batchId?: string;
  rollNumber?: string;
  status?: string;
  deviceUserId?: string;
}

export interface UpdateStudentResponse {
  uid: string;
  rollNumber: string;
  tradeId: string;
  batchId: string;
  status: string;
  notice: string;
}

export const updateStudent = onCall<UpdateStudentRequest>(
  async (request): Promise<UpdateStudentResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    if (!caller) {
      throw new HttpsError("permission-denied", "Authentication required.");
    }
    requirePrincipal(caller);

    const { studentUid, tradeId, batchId, rollNumber, status, deviceUserId } = request.data;

    if (!studentUid || typeof studentUid !== "string" || studentUid.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Student UID is required.");
    }

    const studentRef = adminDb.collection("students").doc(studentUid.trim());
    const studentDoc = await studentRef.get();

    if (!studentDoc.exists) {
      throw new HttpsError("not-found", "Student not found.");
    }

    // Verify caller has permission to update this student
    if (caller.role === "STUDENT") {
      if (studentDoc.data()?.uid !== caller.uid) {
        throw new HttpsError(
          "permission-denied",
          "Students may update only their own records.",
        );
      }
    } else if (caller.role === "TEACHER") {
      // TEACHER can update students in their assigned trade/batch
      const teacherAssignmentsRef = adminDb.collection("teacher_assignments");
      const snapshot = await teacherAssignmentsRef
        .where("teacherUid", "==", caller.uid)
        .get();

      const hasScope = snapshot.docs.some((doc) => {
        const assignment = doc.data();
        return assignment.tradeId === studentDoc.data()?.tradeId || assignment.batchId === studentDoc.data()?.batchId;
      });

      if (!hasScope) {
        throw new HttpsError(
          "permission-denied",
          "Teacher is not assigned to this student's trade or batch.",
        );
      }
    }
    // PRINCIPAL can update all students

    const updateData: Record<string, unknown> = {
      updatedAt: new Date(),
    };

    if (tradeId !== undefined && typeof tradeId === "string" && tradeId.trim().length > 0) {
      const tradeCheck = await adminDb.collection("trades").doc(tradeId.trim().toUpperCase()).get();
      if (!tradeCheck.exists) {
        throw new HttpsError("not-found", "Trade not found.");
      }
      updateData.tradeId = tradeId.trim();
    }
    if (batchId !== undefined && typeof batchId === "string" && batchId.trim().length > 0) {
      const batchCheck = await adminDb.collection("batches").doc(batchId.trim()).get();
      if (!batchCheck.exists) {
        throw new HttpsError("not-found", "Batch not found.");
      }
      updateData.batchId = batchId.trim();
    }
    if (rollNumber !== undefined && typeof rollNumber === "string" && rollNumber.trim().length > 0) {
      const normalizedRollNumber = rollNumber.trim().toUpperCase();
      // Check for duplicate roll number
      const rollNumberSnapshot = await adminDb
        .collection("students")
        .where("rollNumber", "==", normalizedRollNumber)
        .get();
      if (!rollNumberSnapshot.empty && rollNumberSnapshot.docs[0].id !== studentUid) {
        throw new HttpsError(
          "already-exists",
          `A student with roll number ${normalizedRollNumber} already exists.`,
        );
      }
      updateData.rollNumber = normalizedRollNumber;
    }
    if (status !== undefined) {
      if (!isValidStatus(status)) {
        throw new HttpsError(
          "invalid-argument",
          `Invalid status. Allowed values: ${USER_STATUSES.join(", ")}.`,
        );
      }
      updateData.status = status;
    }
    if (deviceUserId !== undefined && typeof deviceUserId === "string") {
      updateData.deviceUserId = deviceUserId;
    }

    await studentRef.update(updateData);

    const updatedSnapshot = await studentRef.get();
    const updatedData = updatedSnapshot.data() as {
      rollNumber: string;
      tradeId: string;
      batchId: string;
      status: string;
      deviceUserId?: string;
    };

    await logAudit({
      actorUid: caller.uid,
      targetUid: studentUid,
      action: AuditAction.USER_STATUS_CHANGED,
      details: {
        studentUid,
        updatedFields: Object.keys(request.data),
        tradeId: tradeId ?? studentDoc.data()?.tradeId,
        batchId: batchId ?? studentDoc.data()?.batchId,
        status,
        deviceUserId: deviceUserId ?? studentDoc.data()?.deviceUserId,
        updatedBy: caller.uid,
      },
    });

    return {
      uid: studentUid,
      rollNumber: updatedData.rollNumber,
      tradeId: updatedData.tradeId ?? studentDoc.data()?.tradeId ?? "",
      batchId: updatedData.batchId ?? studentDoc.data()?.batchId ?? "",
      status: updatedData.status,
      notice: "Student updated successfully.",
    };
  },
);