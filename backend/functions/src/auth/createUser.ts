/**
 * Secure user creation Cloud Function.
 *
 * Only an authenticated, active ADMIN may create accounts for TEACHER
 * and STUDENT roles. Creating ADMIN or PRINCIPAL accounts through this
 * endpoint is deliberately not supported (see the administrator bootstrap
 * procedure in backend/README.md).
 *
 * Flow:
 *   1. Verify the caller (Firebase Auth ID token -> trusted role).
 *   2. Validate input (email, name, role, status).
 *   3. Reject duplicate emails.
 *   4. Create the Firebase Authentication user with a temporary password.
 *   5. Set the custom claim `role` (trusted source of truth for authorization).
 *   6. Create the matching Firestore users document.
 *   7. Audit log the operation.
 *   8. Return only non-sensitive data (never the password).
 *
 * On partial failure after step 4, the Authentication user is rolled back to
 * avoid orphan accounts.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { randomBytes } from "crypto";
import { adminAuth, adminDb } from "../utils/admin";
import {
  isValidRole,
  isValidStatus,
  Role,
  USER_STATUSES,
} from "../utils/permissions";
import { getCallerUser, requireAdmin } from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface CreateUserRequest {
  email: string;
  name: string;
  role: string;
  status?: string;
  username?: string;
}

export interface CreateUserResponse {
  uid: string;
  email: string;
  username: string;
  name: string;
  role: Role;
  status: string;
  notice: string;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_REGEX = /^[a-z0-9._-]{3,32}$/;
const DEFAULT_TEMP_PASSWORD_LENGTH = 12;

/**
 * Generates a strong temporary password. It must be reset by the user on
 * first sign-in (out of scope for Phase 1; communicated out-of-band).
 */
function generateTempPassword(length = DEFAULT_TEMP_PASSWORD_LENGTH): string {
  const charset =
    "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*";
  const bytes = randomBytes(length);
  let password = "";
  for (let i = 0; i < length; i++) {
    password += charset[bytes[i]! % charset.length];
  }
  return password;
}

export const createUser = onCall<CreateUserRequest>(
  async (request): Promise<CreateUserResponse> => {
    // ------------------------------------------------------------------
    // 1. Authenticate and authorize the caller (ADMIN only).
    // ------------------------------------------------------------------
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requireAdmin(caller);

    // ------------------------------------------------------------------
    // 2. Validate input. Never trust frontend-supplied roles beyond the
    //    allowed set; ADMIN and PRINCIPAL creation are blocked here.
    // ------------------------------------------------------------------
    const { email, name, role, status, username } = request.data;

    if (!email || typeof email !== "string" || !EMAIL_REGEX.test(email)) {
      throw new HttpsError("invalid-argument", "A valid email is required.");
    }

    if (!name || typeof name !== "string" || name.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Name is required.");
    }

    if (!isValidRole(role)) {
      throw new HttpsError(
        "invalid-argument",
        `Invalid role. Allowed roles: TEACHER, STUDENT.`,
      );
    }

    if (role === "ADMIN") {
      throw new HttpsError(
        "permission-denied",
        "Creating ADMIN accounts via this endpoint is not allowed. " +
          "Use the separately approved controlled administrator provisioning procedure (see README).",
      );
    }

    if (role === "PRINCIPAL") {
      throw new HttpsError(
        "permission-denied",
        "Creating PRINCIPAL accounts via this endpoint is not allowed. " +
          "Use the secure administrator bootstrap procedure (see README).",
      );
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

    const normalizedEmail = email.trim().toLowerCase();
    const normalizedName = name.trim();

    // ------------------------------------------------------------------
    // 3. Reject duplicate emails.
    // ------------------------------------------------------------------
    try {
      await adminAuth.getUserByEmail(normalizedEmail);
      throw new HttpsError("already-exists", "An account with this email already exists.");
    } catch (err) {
      if (err instanceof HttpsError) {
        throw err;
      }
      const authErr = err as { code?: string };
      if (authErr.code === "auth/user-not-found") {
        // Email is available.
      } else if (authErr.code === "auth/email-already-exists") {
        throw new HttpsError("already-exists", "An account with this email already exists.");
      } else {
        throw err;
      }
    }

    // ------------------------------------------------------------------
    // Resolve the username: explicit, or default to the email local part.
    // ------------------------------------------------------------------
    let normalizedUsername: string;
    if (username === undefined || username === null || String(username).trim() === "") {
      normalizedUsername = normalizedEmail.split("@")[0];
    } else {
      normalizedUsername = String(username).trim().toLowerCase();
    }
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

    // ------------------------------------------------------------------
    // 4. Create the Firebase Authentication user.
    // ------------------------------------------------------------------
    const tempPassword = generateTempPassword();
    let userRecord: admin.auth.UserRecord;
    try {
      userRecord = await adminAuth.createUser({
        email: normalizedEmail,
        emailVerified: false,
        displayName: normalizedName,
        password: tempPassword,
        disabled: false,
      });
    } catch (err) {
      throw new HttpsError(
        "internal",
        "Failed to create the Authentication account.",
        err as Error,
      );
    }

    // ------------------------------------------------------------------
    // 5-7. Set custom claims, create Firestore document, audit log.
    //      Roll back the Auth user if anything fails here.
    // ------------------------------------------------------------------
    try {
      await adminAuth.setCustomUserClaims(userRecord.uid, { role });

      const now = new Date();
      const collectionName = role === "TEACHER" ? "teachers" : "students";
      await adminDb.collection(collectionName).doc(userRecord.uid).set({
        uid: userRecord.uid,
        name: normalizedName,
        email: normalizedEmail,
        username: normalizedUsername,
        role,
        status: userStatus,
        createdAt: now,
        updatedAt: now,
      });

      await logAudit({
        actorUid: caller.uid,
        targetUid: userRecord.uid,
        action: AuditAction.USER_CREATED,
        details: {
          email: normalizedEmail,
          role,
          status: userStatus,
          createdBy: caller.uid,
        },
      });

      return {
        uid: userRecord.uid,
        email: normalizedEmail,
        username: normalizedUsername,
        name: normalizedName,
        role,
        status: userStatus,
        notice:
          "Account created. Use 'Forgot password' on the login page to set a password.",
      };
    } catch (err) {
      try {
        await adminAuth.deleteUser(userRecord.uid);
      } catch {
        // Best-effort rollback; the original error is re-thrown below.
      }
      if (err instanceof HttpsError) {
        throw err;
      }
      throw new HttpsError(
        "internal",
        "Failed to complete account provisioning. The Authentication user was rolled back.",
        err as Error,
      );
    }
  },
);


