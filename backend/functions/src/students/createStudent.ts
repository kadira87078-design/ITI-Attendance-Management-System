/**
 * Student creation Cloud Function.
 *
 * Only an ADMIN may create student accounts. Student UIDs are auto-generated.
 * Roll numbers must be unique across the system. Student accounts are created
 * via Firebase Auth with the STUDENT role set as a custom claim.
 *
 * Flow:
 *   1. Authorize the caller as ADMIN.
 *   2. Validate input (name, trade, batch, rollNumber, email, username, password, deviceUserId).
 *   3. Check for duplicate roll numbers.
 *   4. Create the Firebase Authentication user with the provided password.
 *   5. Set the custom claim `role: "STUDENT"`.
 *   6. Atomically create the students document and the authoritative
 *      users/{uid} profile required by authorization and login.
 *   7. Audit log the operation.
 *   8. Return the created student data (excluding sensitive fields).
 *
 * On partial failure after step 4, the newly created Authentication user is
 * rolled back. Pre-existing accounts are never deleted.
 */

import * as admin from "firebase-admin";
import { createHash } from "crypto";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminAuth, adminDb } from "../utils/admin";
import { studentKeyFromNameRoll } from "../utils/students";
import {
  assertLoginIdAvailable,
  registerLoginId,
} from "../utils/loginIdRegistry";
import {
  isValidRole,
  isValidStatus,
  Role,
  USER_STATUSES,
} from "../utils/permissions";
import { getCallerUser, requireAdmin } from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface CreateStudentRequest {
  name: string;
  tradeId?: string;
  batchId?: string;
  rollNumber: string;
  email: string;
  username: string;
  password: string;
  confirmPassword: string;
  deviceUserId?: string; // eTimeTrackLite user ID for future integration
  status?: string;
  phone?: string;
  address?: string;
  dateOfBirth?: string;
  admissionDate?: string;
  parentGuardianName?: string;
  parentGuardianPhone?: string;
}

export interface CreateStudentResponse {
  uid: string;
  studentDocId?: string;
  studentKey?: string;
  email: string;
  username: string;
  name: string;
  rollNumber: string;
  tradeId: string;
  batchId: string;
  status: string;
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

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Derives a valid 3-32 char username from a roll number (mirror of server). */
export function deriveStudentUsername(normalizedRollNumber: string): string {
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

export const createStudent = onCall<CreateStudentRequest>(
  async (request): Promise<CreateStudentResponse> => {
    // ------------------------------------------------------------------
    // 1. Authenticate and authorize the caller (ADMIN only, mirroring the
    //    server backend's createStudent gate).
    // ------------------------------------------------------------------
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requireAdmin(caller);

    // ------------------------------------------------------------------
    // 2. Validate input.
    // ------------------------------------------------------------------
    const {
      name,
      tradeId,
      batchId,
      rollNumber,
      email,
      username,
      password,
      confirmPassword,
      deviceUserId,
      status,
      phone,
      address,
      dateOfBirth,
      admissionDate,
      parentGuardianName,
      parentGuardianPhone,
    } = request.data;

    if (!name || typeof name !== "string" || name.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Name is required.");
    }

    const normalizedName = name.trim();

    // Trade and Batch are independent optional scopes: a student may have
    // only a trade, only a batch (legacy), or neither (unassigned).
    const hasTrade = typeof tradeId === "string" && tradeId.trim().length > 0;
    const hasBatch = typeof batchId === "string" && batchId.trim().length > 0;

    if (!rollNumber || typeof rollNumber !== "string" || rollNumber.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Roll number is required.");
    }

    const normalizedRollNumber = rollNumber.trim().toUpperCase();
    if (!/^[0-9]+$/.test(normalizedRollNumber)) {
      throw new HttpsError("invalid-argument", "Roll Number must contain digits only (0–9).");
    }

    if (!email || typeof email !== "string" || !EMAIL_REGEX.test(email.trim())) {
      throw new HttpsError("invalid-argument", "A valid email is required.");
    }
    const normalizedEmail = email.trim().toLowerCase();

    try {
      await adminAuth.getUserByEmail(normalizedEmail);
      throw new HttpsError(
        "already-exists",
        `An account with email ${normalizedEmail} already exists.`,
      );
    } catch (err) {
      if (err instanceof HttpsError) {
        throw err;
      }
      const authErr = err as { code?: string };
      if (authErr.code === "auth/user-not-found") {
        // Email is available.
      } else if (authErr.code === "auth/email-already-exists") {
        throw new HttpsError(
          "already-exists",
          `An account with email ${normalizedEmail} already exists.`,
        );
      } else {
        throw err;
      }
    }

    // Username optional: derive a valid 3-32 char username from the roll
    // when not supplied (mirrors server derivation; short/long rolls padded
    // or hash-truncated so they never fail creation on username format).
    const normalizedUsername =
      username && typeof username === "string" && username.trim().length > 0
        ? username.trim().toLowerCase()
        : deriveStudentUsername(normalizedRollNumber);

    if (!password || typeof password !== "string") {
      throw new HttpsError("invalid-argument", "Password is required.");
    }
    if (password.length < 6) {
      throw new HttpsError("invalid-argument", "Password must be at least 6 characters.");
    }
    if (confirmPassword !== password) {
      throw new HttpsError("invalid-argument", "Password and confirm password must match.");
    }

    if (deviceUserId && typeof deviceUserId !== "string") {
      throw new HttpsError("invalid-argument", "Device user ID must be a string.");
    }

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

    // ------------------------------------------------------------------
    // 3. Check for duplicate roll numbers.
    // ------------------------------------------------------------------
    const rollNumberSnapshot = await adminDb
      .collection("students")
      .where("rollNumber", "==", normalizedRollNumber)
      .get();

    if (!rollNumberSnapshot.empty) {
      throw new HttpsError(
        "already-exists",
        `A student with roll number ${normalizedRollNumber} already exists.`,
      );
    }

    // ------------------------------------------------------------------
    // 4. Create the Firebase Authentication user.
    // ------------------------------------------------------------------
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
      if (!snap.empty) {
        usernameTaken = true;
        break;
      }
    }
    if (usernameTaken) {
      throw new HttpsError(
        "already-exists",
        `Username "${normalizedUsername}" is already taken.`,
      );
    }
    // Check rollNumber uniqueness in login_id_registry (student login identifier)
    await assertLoginIdAvailable(normalizedRollNumber);
    const optionalFields: Record<string, string> = {};
    const dateOfBirthValue = validateDateField(dateOfBirth, "Date of birth");
    if (dateOfBirthValue) optionalFields.dateOfBirth = dateOfBirthValue;
    const admissionDateValue = validateDateField(admissionDate, "Admission date");
    if (admissionDateValue) optionalFields.admissionDate = admissionDateValue;
    const profileMaxLengths: Record<string, number> = {
      phone: 32,
      parentGuardianPhone: 32,
      address: 500,
      parentGuardianName: 120,
    };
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
        if (value.trim().length > profileMaxLengths[field]) {
          throw new HttpsError(
            "invalid-argument",
            `${field} must be at most ${profileMaxLengths[field]} characters.`,
          );
        }
        if (value.trim()) optionalFields[field] = value.trim();
      }
    }
    let userRecord: admin.auth.UserRecord;
    try {
      userRecord = await adminAuth.createUser({
        email: normalizedEmail,
        emailVerified: false,
        displayName: normalizedName,
        password: password,
        disabled: false,
      });
    } catch (err) {
      if (
        typeof err === "object" &&
        err !== null &&
        (err as { code?: string }).code === "auth/email-already-exists"
      ) {
        throw new HttpsError(
          "already-exists",
          `An account with email ${normalizedEmail} already exists.`,
        );
      }
      throw new HttpsError(
        "internal",
        "Failed to create the Authentication account.",
        err as Error,
      );
    }

    // ------------------------------------------------------------------
    // 5-7. Set custom claims and provision both Firestore documents in one
    //      atomic batch. Roll back the newly created Auth user on failure.
    // ------------------------------------------------------------------
    const studentDocId =
      studentKeyFromNameRoll(normalizedName, normalizedRollNumber) || userRecord.uid;
    try {
      await adminAuth.setCustomUserClaims(userRecord.uid, { role: "STUDENT" });

      const now = new Date();
      const batch = adminDb.batch();

      // `create` (not `set`) guarantees that an existing profile can never be
      // overwritten. A freshly generated Auth UID should not collide.
      batch.create(adminDb.collection("students").doc(studentDocId), {
        uid: userRecord.uid,
        studentKey: studentDocId,
        name: normalizedName,
        username: normalizedUsername,
        email: normalizedEmail,
        rollNumber: normalizedRollNumber,
        tradeId: hasTrade ? (tradeId as string).trim() : "",
        batchId: hasBatch ? (batchId as string).trim() : "",
        status: userStatus,
        role: "STUDENT",
        deviceUserId: deviceUserId ?? null,
        ...optionalFields,
        createdAt: now,
        updatedAt: now,
      });

      // Register the student's rollNumber in login_id_registry
      batch.create(
        adminDb.collection("login_id_registry").doc(normalizedRollNumber),
        {
          uid: userRecord.uid,
          role: "STUDENT",
          email: normalizedEmail,
          createdAt: now,
          updatedAt: now,
        },
      );

      await batch.commit();
    } catch (err) {
      try {
        await adminAuth.deleteUser(userRecord.uid);
      } catch {
        // Best-effort rollback; original error is re-thrown below.
      }
      if (err instanceof HttpsError) {
        throw err;
      }
      throw new HttpsError(
        "internal",
        "Failed to complete student provisioning. The Authentication user was rolled back.",
        err as Error,
      );
    }

    // Audit logging is best-effort after provisioning: a logging outage must
    // not report failure for an account that already exists (which would
    // invite a duplicate retry).
    try {
      await logAudit({
        actorUid: caller.uid,
        targetUid: userRecord.uid,
        action: AuditAction.USER_CREATED,
        details: {
          email: normalizedEmail,
          rollNumber: normalizedRollNumber,
          tradeId: hasTrade ? (tradeId as string).trim() : "",
          batchId: hasBatch ? (batchId as string).trim() : "",
          createdBy: caller.uid,
        },
      });
    } catch (err) {
      console.error("Failed to write audit log for createStudent.", err);
    }

    return {
      uid: userRecord.uid,
      studentDocId,
      studentKey: studentDocId,
      email: normalizedEmail,
      username: normalizedUsername,
      name: normalizedName,
      rollNumber: normalizedRollNumber,
      tradeId: hasTrade ? (tradeId as string).trim() : "",
      batchId: hasBatch ? (batchId as string).trim() : "",
      status: userStatus,
      notice: "Account created.",
    };
  },
);