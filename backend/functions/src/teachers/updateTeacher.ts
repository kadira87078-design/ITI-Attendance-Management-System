/**
 * Teacher update Cloud Function.
 *
 * Only a PRINCIPAL may update teacher details. Trade and batch assignments
 * are validated. Status changes are allowed.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requireAdmin } from "../utils/authz";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface UpdateTeacherRequest {
  teacherUid: string;
  tradeId?: string;
  batchId?: string;
  status?: string;
  username?: string;
  phone?: string;
  address?: string;
  joiningDate?: string;
  designation?: string;
}

export interface UpdateTeacherResponse {
  uid: string;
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

export const updateTeacher = onCall<UpdateTeacherRequest>(
  async (request): Promise<UpdateTeacherResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    if (!caller) {
      throw new HttpsError("permission-denied", "Authentication required.");
    }
    requireAdmin(caller);

    const { teacherUid, tradeId, batchId, status, username, phone, address, joiningDate, designation } =
      request.data;

    if (!teacherUid || typeof teacherUid !== "string" || teacherUid.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Teacher UID is required.");
    }

    const teacherRef = adminDb.collection("teachers").doc(teacherUid.trim());
    const teacherDoc = await teacherRef.get();

    if (!teacherDoc.exists) {
      throw new HttpsError("not-found", "Teacher not found.");
    }

    // ADMIN-only update (requireAdmin above, mirroring the server backend);
    // there is no self-service exception for teachers here.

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
    if (status !== undefined) {
      if (!isValidStatus(status)) {
        throw new HttpsError(
          "invalid-argument",
          `Invalid status. Allowed values: ${USER_STATUSES.join(", ")}.`,
        );
      }
      updateData.status = status;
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
        if (snap.docs.some((d) => d.id !== teacherUid.trim())) {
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
    const joiningDateValue = validateDateField(joiningDate, "Joining date");
    if (joiningDateValue) updateData.joiningDate = joiningDateValue;
    for (const [field, value] of [
      ["phone", phone],
      ["address", address],
      ["designation", designation],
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

    if (Object.keys(usersSync).length > 0) {
      const batch = adminDb.batch();
      batch.update(teacherRef, updateData);
      // No "users" collection sync needed - teacher profile is in "teachers" collection only
      await batch.commit();
    } else {
      await teacherRef.update(updateData);
    }

    const updatedSnapshot = await teacherRef.get();
    const updatedData = updatedSnapshot.data() as {
      tradeId: string;
      batchId: string;
      status: string;
      username?: string;
    };

    await logAudit({
      actorUid: caller.uid,
      targetUid: teacherUid,
      action: AuditAction.USER_STATUS_CHANGED,
      details: {
        teacherUid,
        updatedFields: Object.keys(request.data),
        tradeId: tradeId ?? teacherDoc.data()?.tradeId,
        batchId: batchId ?? teacherDoc.data()?.batchId,
        status,
        updatedBy: caller.uid,
      },
    });

    return {
      uid: teacherUid,
      tradeId: updatedData.tradeId,
      batchId: updatedData.batchId,
      status: updatedData.status,
      username: updatedData.username ?? teacherDoc.data()?.username ?? "",
      notice: "Teacher updated successfully.",
    };
  },
);