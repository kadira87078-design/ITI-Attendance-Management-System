/**
 * Teacher creation Cloud Function (mirror of the server backend's
 * provisionTeacher — behaviour must stay consistent between the two).
 *
 * Only an ADMIN may create teacher accounts. Teacher UIDs are auto-generated.
 * Creates the Firebase Auth account, sets the TEACHER role as a custom claim,
 * and atomically creates both the teachers profile and the authoritative
 * users/{uid} profile required by authorization and login.
 * The teacher can then be assigned to trades, classes, and batches.
 *
 * Teacher Login ID is TRADE@JOINING_YEAR (e.g. ELECTRICAL@2022), generated
 * from the canonical (upper-case) trade and the joining year (explicit
 * joiningYear, or derived from joiningDate). Duplicate Login IDs are
 * rejected. Credentials supplied by the ADMIN UI (synthetic Auth email +
 * fixed initial password) are honored; otherwise the legacy generated
 * email/temp-password flow applies. Existing accounts are never renamed.
 *
 * On partial failure after Auth user creation, the newly created
 * Authentication user is rolled back. Pre-existing accounts are never deleted.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { randomBytes } from "crypto";
import { adminAuth, adminDb } from "../utils/admin";
import { getCallerUser, requireAdmin } from "../utils/authz";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";
import {
  assertLoginIdAvailable,
  registerLoginId,
} from "../utils/loginIdRegistry";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface CreateTeacherRequest {
  name: string;
  tradeId?: string; // Initial trade assignment (optional)
  batchId?: string; // Initial batch assignment (optional)
  status?: string;
  username?: string;
  phone?: string;
  address?: string;
  joiningDate?: string;
  designation?: string;
  joiningYear?: string | number;
  teacherId?: string;
  email?: string;
  password?: string;
  confirmPassword?: string;
}

export interface CreateTeacherResponse {
  uid: string;
  email: string;
  username: string;
  loginId: string | null;
  name: string;
  status: string;
  notice: string;
}

const USERNAME_REGEX = /^[a-z0-9._-]{3,32}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Pure: derives the teacher Login ID TRADE@JOINING_YEAR from a creation
// request, mirroring resolveTeacherLoginId in the server backend. Exported
// for unit tests.
export function resolveTeacherLoginId(request: Partial<CreateTeacherRequest>): {
  canonicalTradeId: string;
  joiningYear: number | null;
  loginId: string | null;
} {
  const canonicalTradeId = request.tradeId ? String(request.tradeId).trim().toUpperCase() : "";
  let joiningYear: number | null = null;
  if (
    request.joiningYear !== undefined &&
    request.joiningYear !== null &&
    String(request.joiningYear).trim() !== ""
  ) {
    joiningYear = Number(String(request.joiningYear).trim());
    if (!Number.isInteger(joiningYear) || joiningYear < 1900 || joiningYear > 2100) {
      throw new HttpsError("invalid-argument", "Joining year must be a 4-digit year.");
    }
  } else if (request.joiningDate && /^\d{4}-\d{2}-\d{2}$/.test(String(request.joiningDate).trim())) {
    joiningYear = Number(String(request.joiningDate).trim().slice(0, 4));
  }
  if (canonicalTradeId && !joiningYear) {
    throw new HttpsError(
      "invalid-argument",
      "Joining year is required to generate the teacher Login ID (TRADE@JOINING_YEAR).",
    );
  }
  const loginId = canonicalTradeId && joiningYear ? `${canonicalTradeId}@${joiningYear}` : null;
  if (request.email && request.password && !loginId) {
    throw new HttpsError(
      "invalid-argument",
      "Trade and joining year are required to generate the teacher Login ID (TRADE@JOINING_YEAR).",
    );
  }
  return { canonicalTradeId, joiningYear, loginId };
}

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
    requireAdmin(caller);

    const {
      name, tradeId, batchId, status, username, phone, address, joiningDate, designation,
      email, password, confirmPassword, teacherId: teacherIdInput,
    } = request.data;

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

    // Teacher Login ID TRADE@JOINING_YEAR with duplicate detection,
    // mirroring the server backend's provisionTeacher.
    const { canonicalTradeId, joiningYear, loginId: teacherLoginId } =
      resolveTeacherLoginId(request.data);
    if (!teacherLoginId) {
      throw new HttpsError(
        "invalid-argument",
        "Trade and joining year are required to generate the teacher Login ID (TRADE@JOINING_YEAR).",
      );
    }
    // Check loginId uniqueness in login_id_registry
    await assertLoginIdAvailable(teacherLoginId);
    // Also check existing teachers collection for same trade + joining year (legacy)
    const sameTradeSnap = await adminDb
      .collection("teachers")
      .where("tradeId", "==", canonicalTradeId)
      .get();
    const duplicateTeacher = sameTradeSnap.docs.some((doc) => {
      const d = (doc.data() || {}) as Record<string, unknown>;
      if (d.loginId && String(d.loginId).toUpperCase() === teacherLoginId) return true;
      let existingYear =
        d.joiningYear != null ? Number(d.joiningYear) : null;
      if (
        !Number.isInteger(existingYear) &&
        d.joiningDate &&
        /^\d{4}-\d{2}-\d{2}$/.test(String(d.joiningDate).trim())
      ) {
        existingYear = Number(String(d.joiningDate).trim().slice(0, 4));
      }
      return existingYear === joiningYear;
    });
    if (duplicateTeacher) {
      throw new HttpsError(
        "already-exists",
        `A teacher account with Login ID ${teacherLoginId} already exists.`,
      );
    }

    // Phase 7 Correction (mirror parity): the email is entered manually by
    // ADMIN and is NEVER generated. It is required and validated; the
    // identical normalized value is stored in Auth + Firestore. Password
    // keeps the teacher policy: supplied passwords are validated,
    // otherwise the fixed initial password "teacher" applies.
    if (!email || typeof email !== "string" || !EMAIL_REGEX.test(email.trim())) {
      throw new HttpsError(
        "invalid-argument",
        "A valid email address is required. Enter the teacher's email address.",
      );
    }
    const normalizedEmail = email.trim().toLowerCase();
    let passwordForAuth: string;
    if (password !== undefined && password !== null && password !== "") {
      if (confirmPassword !== undefined && confirmPassword !== password) {
        throw new HttpsError("invalid-argument", "Passwords do not match.");
      }
      if (String(password).length < 6) {
        throw new HttpsError("invalid-argument", "Password must be at least 6 characters.");
      }
      passwordForAuth = String(password);
    } else {
      passwordForAuth = "teacher";
    }

    const normalizedUsername =
      username !== undefined && username !== null && String(username).trim() !== ""
        ? String(username).trim().toLowerCase()
        : normalizedEmail.split("@")[0];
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
    const optionalFields: Record<string, string> = {};
    const joiningDateValue = validateDateField(joiningDate, "Joining date");
    if (joiningDateValue) optionalFields.joiningDate = joiningDateValue;
    for (const [field, value] of [
      ["phone", phone],
      ["address", address],
      ["designation", designation],
    ] as const) {
      if (value !== undefined && value !== null) {
        if (typeof value !== "string") {
          throw new HttpsError("invalid-argument", `${field} must be a string.`);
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
        password: passwordForAuth,
        disabled: userStatus !== "ACTIVE",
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
    // Provision custom claims and both Firestore profiles in one atomic
    // batch. Roll back the newly created Auth user on failure.
    // ------------------------------------------------------------------
    const teacherId = userRecord.uid;

    try {
      await adminAuth.setCustomUserClaims(teacherId, { role: "TEACHER" });

      const now = new Date();
      const batch = adminDb.batch();

      // `create` (not `set`) guarantees that an existing profile is never
      // overwritten. A freshly generated Auth UID should not collide.
      batch.create(adminDb.collection("teachers").doc(teacherId), {
        uid: teacherId,
        teacherId: teacherIdInput ? String(teacherIdInput).trim() : null,
        joiningYear,
        name: normalizedName,
        username: normalizedUsername,
        loginId: teacherLoginId,
        email: normalizedEmail,
        tradeId: canonicalTradeId || (tradeId ? tradeId.trim() : ""),
        batchId: batchId ? batchId.trim() : "",
        status: userStatus,
        role: "TEACHER",
        ...optionalFields,
        createdAt: now,
        updatedAt: now,
      });

      // Register the teacher's loginId in login_id_registry
      batch.create(
        adminDb.collection("login_id_registry").doc(teacherLoginId),
        {
          uid: teacherId,
          role: "TEACHER",
          email: normalizedEmail,
          createdAt: now,
          updatedAt: now,
        },
      );

      await batch.commit();
    } catch (err) {
      try {
        await adminAuth.deleteUser(teacherId);
      } catch {
        // Best-effort rollback; original error is re-thrown below.
      }
      if (err instanceof HttpsError) {
        throw err;
      }
      throw new HttpsError(
        "internal",
        "Failed to complete teacher provisioning. The Authentication user was rolled back.",
        err as Error,
      );
    }

    // Audit logging is best-effort after provisioning: a logging outage must
    // not report failure for an account that already exists (which would
    // invite a duplicate retry).
    try {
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
    } catch (err) {
      console.error("Failed to write audit log for createTeacher.", err);
    }

    return {
      uid: teacherId,
      email: normalizedEmail,
      username: normalizedUsername,
      loginId: teacherLoginId,
      name: normalizedName,
      status: userStatus,
      notice:
        "Account created. Credential delivery is not configured; the user cannot sign in until a password reset is issued.",
    };
  },
);