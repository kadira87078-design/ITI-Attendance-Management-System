/**
 * Teacher creation Cloud Function.
 *
 * Only a PRINCIPAL may create teacher accounts. Teacher UIDs are auto-generated.
 * Creates the Firebase Auth account and sets the TEACHER role as a custom claim.
 * Also creates a teacher profile document in Firestore.
 * The teacher can then be assigned to trades, classes, and batches.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { randomBytes } from "crypto";
import { adminAuth, adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface CreateTeacherRequest {
  name: string;
  tradeId?: string; // Initial trade assignment (optional)
  batchId?: string; // Initial batch assignment (optional)
  status?: string;
}

export interface CreateTeacherResponse {
  uid: string;
  email: string;
  name: string;
  status: string;
  notice: string;
}

const DEFAULT_TEMP_PASSWORD_LENGTH = 12;

function generateTempPassword(length = DEFAULT_TEMP_PASSWORD_LENGTH): string {
  const charset =
    "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*";
  const bytes = randomBytes(length);
  let password = "";
  for (let i = 0; i < length; i++) {
    password += charset[bytes[i] % charset.length];
  }
  return password;
}

export const createTeacher = onCall<CreateTeacherRequest>(
  async (request): Promise<CreateTeacherResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requirePrincipal(caller);

    const { name, tradeId, batchId, status } = request.data;

    if (!name || typeof name !== "string" || name.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Name is required.");
    }

    const normalizedName = name.trim();

    let userStatus: string;
    if (status === undefined) {
      userStatus = "ACTIVE";
    } else if (isValidStatus(status)) {
      userStatus = status;
    } else {
      throw new HttpsError(
        "invalid-argument",
        `Invalid status. Allowed values: ${USER_STATUSES.join(", ")}.`,
      );
    }

    // Generate a unique email for the teacher
    const normalizedEmail = `teacher-${normalizedName.toLowerCase().replace(/\s+/g, ".")}@iti.edu`;

    let userRecord: admin.auth.UserRecord;
    try {
      userRecord = await adminAuth.createUser({
        email: normalizedEmail,
        emailVerified: false,
        displayName: normalizedName,
        password: generateTempPassword(),
        disabled: false,
      });
    } catch (err) {
      throw new HttpsError(
        "internal",
        "Failed to create the Authentication account.",
        err as Error,
      );
    }

    // Set the TEACHER custom claim
    try {
      await adminAuth.setCustomUserClaims(userRecord.uid, { role: "TEACHER" });
    } catch (err) {
      // Roll back the Auth user creation
      try {
        await adminAuth.deleteUser(userRecord.uid);
      } catch {}
      throw new HttpsError(
        "internal",
        "Failed to set custom claims on the newly created account.",
        err as Error,
      );
    }

    // Create the teacher profile in Firestore
    const teacherId = userRecord.uid;
    const now = new Date();

    try {
      await adminDb.collection("teachers").doc(teacherId).set({
        uid: teacherId,
        name: normalizedName,
        email: normalizedEmail,
        tradeId: tradeId ? tradeId.trim() : "",
        batchId: batchId ? batchId.trim() : "",
        status: userStatus,
        createdAt: now,
        updatedAt: now,
      });
    } catch (err) {
      // Roll back the Auth user if Firestore write fails
      try {
        await adminAuth.deleteUser(userRecord.uid);
      } catch {}
      throw new HttpsError(
        "internal",
        "Failed to create teacher profile in Firestore.",
        err as Error,
      );
    }

    // Audit log the operation
    await logAudit({
      actorUid: caller.uid,
      targetUid: teacherId,
      action: AuditAction.USER_CREATED,
      details: {
        email: normalizedEmail,
        name: normalizedName,
        tradeId: tradeId ?? "",
        batchId: batchId ?? "",
        status: userStatus,
        createdBy: caller.uid,
      },
    });

    return {
      uid: teacherId,
      email: normalizedEmail,
      name: normalizedName,
      status: userStatus,
      notice:
        "Account created. Share the temporary password with the teacher through a secure channel.",
    };
  },
);