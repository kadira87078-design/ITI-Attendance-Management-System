/**
 * Student update Cloud Function.
 *
 * Only a PRINCIPAL may update student details. Trade and batch assignments
 * are validated against capacity. Status changes are allowed.
 */

import * as admin from "firebase-admin";
import { createHash } from "crypto";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { resolveStudentDoc, studentAuthUidFromDoc } from "../utils/students";
import { getCallerUser, requireAdmin } from "../utils/authz";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface UpdateStudentRequest {
  studentUid: string;
  tradeId?: string;
  batchId?: string;
  rollNumber?: string;
  status?: string;
  deviceUserId?: string;
  username?: string;
  phone?: string;
  address?: string;
  dateOfBirth?: string;
  admissionDate?: string;
  parentGuardianName?: string;
  parentGuardianPhone?: string;
}

export interface UpdateStudentResponse {
  uid: string;
  studentDocId?: string;
  studentKey?: string;
  rollNumber: string;
  tradeId: string;
  batchId: string;
  status: string;
  username?: string;
  notice: string;
}

const USERNAME_REGEX = /^[a-z0-9._-]{3,32}$/;

function validateDateField(value: unknown, label: string): string {
  if (value === undefined || value === null || String(value).trim() === "") return "";
  const v = String(value).trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!match) {
    throw new HttpsError("invalid-argument", `${label} must be a valid date (YYYY-MM-DD).`);
  }
  const [, y, m, d] = match.map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new HttpsError("invalid-argument", `${label} must be a valid date (YYYY-MM-DD).`);
  }
  return v;
}

/** Mirrors server deriveStudentUsername (see createStudent.ts). */
function deriveStudentUsername(normalizedRollNumber: string): string {
  const sanitized =
    String(normalizedRollNumber || "")
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "student";
  if (sanitized.length >= 3 && sanitized.length <= 32) return sanitized;
  if (sanitized.length < 3) return `student-${sanitized}`;
  const hash = createHash("sha256").update(sanitized).digest("hex").slice(0, 7);
  return `${sanitized.slice(0, 24)}-${hash}`;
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
    requireAdmin(caller);

    const {
      studentUid,
      tradeId,
      batchId,
      rollNumber,
      status,
      deviceUserId,
      username,
      phone,
      address,
      dateOfBirth,
      admissionDate,
      parentGuardianName,
      parentGuardianPhone,
    } = request.data;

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
      // Batch is no longer part of the student UI: changing the trade
      // drops any legacy batch association.
      if (batchId === undefined) {
        updateData.batchId = "";
      }
    }
    if (batchId !== undefined && typeof batchId === "string" && batchId.trim().length > 0) {
      const batchCheck = await adminDb.collection("batches").doc(batchId.trim()).get();
      if (!batchCheck.exists) {
        throw new HttpsError("not-found", "Batch not found.");
      }
      updateData.batchId = batchId.trim();
    }
    // Trade/Batch integrity: when both are present, the batch must belong
    // to the trade. They are independently optional (trade-only or
    // batch-only legacy data is preserved).
    if (updateData.tradeId !== undefined || updateData.batchId !== undefined) {
      const existingForPair = studentDoc.data() || {};
      const finalTrade = (updateData.tradeId as string) || (existingForPair.tradeId as string) || "";
      const finalBatch =
        updateData.batchId !== undefined
          ? (updateData.batchId as string)
          : ((existingForPair.batchId as string) || "");
      if (finalTrade && finalBatch) {
        const finalBatchDoc = await adminDb.collection("batches").doc(finalBatch.trim()).get();
        if (!finalBatchDoc.exists) {
          throw new HttpsError("not-found", "Batch not found.");
        }
        const finalBatchTrade = String((finalBatchDoc.data() || {}).tradeId || "").trim();
        if (finalBatchTrade && finalBatchTrade.toUpperCase() !== finalTrade.trim().toUpperCase()) {
          throw new HttpsError("failed-precondition", "Batch does not belong to the selected trade.");
        }
      }
    }
    if (rollNumber !== undefined && typeof rollNumber === "string" && rollNumber.trim().length > 0) {
      if (!/^[0-9]+$/.test(rollNumber.trim())) {
        throw new HttpsError("invalid-argument", "Roll Number must contain digits only (0–9).");
      }
      const normalizedRollNumber = rollNumber.trim().toUpperCase();
      // Check for duplicate roll number
      const rollNumberSnapshot = await adminDb
        .collection("students")
        .where("rollNumber", "==", normalizedRollNumber)
        .get();
      if (!rollNumberSnapshot.empty && rollNumberSnapshot.docs[0].id !== studentDoc.id) {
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

    const usersSync: Record<string, unknown> = {};
    if (username !== undefined && username !== null && String(username).trim() !== "") {
      const normalizedUsername = String(username).trim().toLowerCase();
      if (!USERNAME_REGEX.test(normalizedUsername)) {
        throw new HttpsError(
          "invalid-argument",
          "Username must be 3-32 characters using lowercase letters, numbers, dot, underscore or hyphen.",
        );
      }
      // Check username uniqueness across all role-specific collections
      let usernameTaken = false;
      for (const collection of ["admins", "principals", "teachers", "students"]) {
        const snap = await adminDb
          .collection(collection)
          .where("username", "==", normalizedUsername)
          .limit(1)
          .get();
        if (snap.docs.some((d) => d.id !== authUid)) {
          usernameTaken = true;
          break;
        }
      }
      if (usernameTaken) {
        throw new HttpsError("already-exists", `Username "${normalizedUsername}" is already taken.`);
      }
      updateData.username = normalizedUsername;
      usersSync.username = normalizedUsername;
    }
    const dateOfBirthValue = validateDateField(dateOfBirth, "Date of birth");
    if (dateOfBirthValue) updateData.dateOfBirth = dateOfBirthValue;
    const admissionDateValue = validateDateField(admissionDate, "Admission date");
    if (admissionDateValue) updateData.admissionDate = admissionDateValue;
    for (const [field, value] of [
      ["phone", phone],
      ["address", address],
      ["parentGuardianName", parentGuardianName],
      ["parentGuardianPhone", parentGuardianPhone],
    ] as const) {
      if (value !== undefined && value !== null) {
        if (typeof value !== "string") {
          throw new HttpsError("invalid-argument", `${field} must be a string.`);
        }
        if (value.trim()) {
          updateData[field] = value.trim();
          if (field === "phone" || field === "address") usersSync[field] = value.trim();
        }
      }
    }

    // Keep Login ID (ROLL+TRADE@LMIT) synced when roll/trade changes.
    {
      const existingForLogin = studentDoc.data() || {};
      const finalRoll = (updateData.rollNumber as string) || (existingForLogin.rollNumber as string) || "";
      const finalTrade = (updateData.tradeId as string) || (existingForLogin.tradeId as string) || "";
      if ((updateData.rollNumber || updateData.tradeId) && finalTrade && finalRoll) {
        const syncedLoginId = `${finalRoll.toUpperCase()}${finalTrade.trim().toUpperCase()}@LMIT`;
        updateData.loginId = syncedLoginId;
        usersSync.loginId = syncedLoginId;
      }
      // Keep a derived username in sync when the roll changes.
      if (updateData.rollNumber && existingForLogin.username) {
        const wasDerived =
          existingForLogin.username === deriveStudentUsername(String(existingForLogin.rollNumber || ""));
        if (wasDerived) {
          const derived = deriveStudentUsername(finalRoll);
          if (derived !== existingForLogin.username) {
            // Check username uniqueness across all role-specific collections
            let usernameTaken = false;
            for (const collection of ["admins", "principals", "teachers", "students"]) {
              const clashSnap = await adminDb
                .collection(collection)
                .where("username", "==", derived)
                .limit(1)
                .get();
              if (!clashSnap.empty && clashSnap.docs[0].id !== authUid) {
                usernameTaken = true;
                break;
              }
            }
            if (!usernameTaken) {
              updateData.username = derived;
              usersSync.username = derived;
            }
          }
        }
      }
    }

    if (Object.keys(usersSync).length > 0) {
      const batch = adminDb.batch();
      batch.update(studentRef, updateData);
      // No "users" collection sync needed - student profile is in "students" collection only
      await batch.commit();
    } else {
      await studentRef.update(updateData);
    }

    const updatedSnapshot = await studentRef.get();
    const updatedData = updatedSnapshot.data() as {
      rollNumber: string;
      tradeId: string;
      batchId: string;
      status: string;
      deviceUserId?: string;
      username?: string;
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
      uid: authUid,
      studentDocId: studentDoc.id,
      studentKey: studentDoc.id,
      rollNumber: updatedData.rollNumber,
      tradeId: updatedData.tradeId ?? studentDoc.data()?.tradeId ?? "",
      batchId: updatedData.batchId ?? studentDoc.data()?.batchId ?? "",
      status: updatedData.status,
      username: updatedData.username ?? studentDoc.data()?.username ?? "",
      notice: "Student updated successfully.",
    };
  },
);