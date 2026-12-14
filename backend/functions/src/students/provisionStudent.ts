/**
 * Shared student provisioning for bulk import (Cloud Functions copy).
 *
 * This mirrors `provisionStudent` in backend/server/src/handlers.js exactly:
 * same validation order, messages and error codes. createStudent keeps its
 * own inline implementation; this module exists so bulkImportStudents can
 * provision (and, in upsert mode, update) many students per call.
 *
 * Profile fields (phone, address, dateOfBirth, admissionDate,
 * parentGuardianName, parentGuardianPhone) are persisted and validated the
 * same way as in createStudent: trimmed strings, strict YYYY-MM-DD dates,
 * loose phone check (digits, +, spaces, dashes; 7-15 digits) and length
 * caps. Unknown fields are ignored. Passwords are never returned.
 */

import * as admin from "firebase-admin";
import { HttpsError } from "firebase-functions/v2/https";
import { randomBytes } from "crypto";
import { adminAuth, adminDb } from "../utils/admin";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";
import type { AppUser } from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface ProvisionStudentRow {
  name?: unknown;
  tradeId?: unknown;
  batchId?: unknown;
  rollNumber?: unknown;
  deviceUserId?: unknown;
  status?: unknown;
  username?: unknown;
  email?: unknown;
  phone?: unknown;
  address?: unknown;
  dateOfBirth?: unknown;
  admissionDate?: unknown;
  parentGuardianName?: unknown;
  parentGuardianPhone?: unknown;
  [key: string]: unknown;
}

export interface ProvisionStudentResult {
  uid: string;
  email: string | null;
  username: string | null;
  name: string | null;
  rollNumber: string;
  tradeId: string | null;
  batchId: string | null;
  status: string | null;
  updated?: boolean;
  notice?: string;
}

const USERNAME_REGEX = /^[a-z0-9._-]{3,32}$/;

function normalizeUsername(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function validateUsernameFormat(username: string): void {
  if (!USERNAME_REGEX.test(username)) {
    throw new HttpsError(
      "invalid-argument",
      "Username must be 3-32 characters using lowercase letters, numbers, dot, underscore or hyphen.",
    );
  }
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

async function assertUsernameAvailable(username: string, excludeUid: string | null): Promise<void> {
  const snap = await adminDb.collection("users").where("username", "==", username).limit(5).get();
  if (snap.docs.some((doc) => doc.id !== excludeUid)) {
    throw new HttpsError("already-exists", `Username "${username}" is already taken.`);
  }
}

// Loose phone validation shared by create/import: digits, +, spaces,
// dashes and parentheses, with 7-15 digits in total.
function assertLoosePhone(v: string, label: string): void {
  if (!/^\+?[0-9\s\-()]+$/.test(v)) {
    throw new HttpsError(
      "invalid-argument",
      `${label} must contain digits, +, spaces or dashes (7-15 digits).`,
    );
  }
  const digits = v.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) {
    throw new HttpsError("invalid-argument", `${label} must contain 7-15 digits.`);
  }
}

function optionalProfileFields(
  row: ProvisionStudentRow,
  dateFields: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  const stringFields = ["phone", "address", "parentGuardianName", "parentGuardianPhone"];
  const maxLengths: Record<string, number> = {
    phone: 32,
    parentGuardianPhone: 32,
    address: 500,
    parentGuardianName: 120,
  };
  for (const field of stringFields) {
    const raw = row[field];
    if (raw !== undefined && raw !== null) {
      if (typeof raw !== "string") {
        throw new HttpsError("invalid-argument", `${field} must be a string.`);
      }
      const v = raw.trim();
      if (maxLengths[field] && v.length > maxLengths[field]) {
        throw new HttpsError(
          "invalid-argument",
          `${field} must be at most ${maxLengths[field]} characters.`,
        );
      }
      if (v) out[field] = v;
    }
  }
  if (out.phone) assertLoosePhone(out.phone, "Phone");
  if (out.parentGuardianPhone) assertLoosePhone(out.parentGuardianPhone, "Parent/guardian phone");
  for (const [field, label] of Object.entries(dateFields)) {
    const v = validateDateField(row[field], label);
    if (v) out[field] = v;
  }
  return out;
}

function invalidStatusError(): HttpsError {
  return new HttpsError(
    "invalid-argument",
    `Invalid status. Allowed values: ${USER_STATUSES.join(", ")}.`,
  );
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

// Upsert path for bulk import: the roll number already exists, so update
// only the non-empty fields supplied in the row. Roll number, uid and the
// login email are never changed; empty values never erase stored data.
async function updateExistingStudent(
  caller: AppUser,
  existingDoc: admin.firestore.QueryDocumentSnapshot,
  row: ProvisionStudentRow,
  normalizedRollNumber: string,
  options: { checkTradeBatchExists?: boolean } = {},
): Promise<ProvisionStudentResult> {
  const checkTradeBatchExists = Boolean(options.checkTradeBatchExists);
  const existing = existingDoc.data() || {};
  const uid = existingDoc.id;
  const updates: Record<string, string> = {};

  if (row.name !== undefined && row.name !== null && String(row.name).trim() !== "") {
    updates.name = String(row.name).trim();
  }
  if (row.tradeId !== undefined && row.tradeId !== null && String(row.tradeId).trim() !== "") {
    updates.tradeId = String(row.tradeId).trim();
  }
  if (row.batchId !== undefined && row.batchId !== null && String(row.batchId).trim() !== "") {
    updates.batchId = String(row.batchId).trim();
  }
  if (row.deviceUserId !== undefined && row.deviceUserId !== null) {
    if (typeof row.deviceUserId !== "string") {
      throw new HttpsError("invalid-argument", "Device user ID must be a string.");
    }
    if (row.deviceUserId.trim() !== "") updates.deviceUserId = row.deviceUserId.trim();
  }
  if (row.status !== undefined && row.status !== null && String(row.status).trim() !== "") {
    if (!isValidStatus(row.status as string)) throw invalidStatusError();
    updates.status = row.status as string;
  }
  if (row.username !== undefined && row.username !== null && String(row.username).trim() !== "") {
    const normalizedUsername = normalizeUsername(row.username);
    validateUsernameFormat(normalizedUsername);
    await assertUsernameAvailable(normalizedUsername, uid);
    updates.username = normalizedUsername;
  }

  const profileFields = optionalProfileFields(row, {
    dateOfBirth: "Date of birth",
    admissionDate: "Admission date",
  });
  Object.assign(updates, profileFields);

  if (checkTradeBatchExists) {
    if (updates.tradeId) {
      const tradeDoc = await adminDb
        .collection("trades")
        .doc(updates.tradeId.toUpperCase())
        .get();
      if (!tradeDoc.exists) {
        throw new HttpsError("not-found", "Specified trade does not exist.");
      }
    }
    if (updates.batchId) {
      const batchDoc = await adminDb.collection("batches").doc(updates.batchId).get();
      if (!batchDoc.exists) {
        throw new HttpsError("not-found", "Specified batch does not exist.");
      }
    }
  }

  const now = new Date();
  const batch = adminDb.batch();
  batch.update(adminDb.collection("students").doc(uid), { ...updates, updatedAt: now });

  const userUpdates: Record<string, string> = {};
  if (updates.name) userUpdates.name = updates.name;
  if (updates.username) userUpdates.username = updates.username;
  if (updates.status) userUpdates.status = updates.status;
  if (updates.phone) userUpdates.phone = updates.phone;
  if (updates.address) userUpdates.address = updates.address;
  if (Object.keys(userUpdates).length > 0) {
    batch.update(adminDb.collection("users").doc(uid), { ...userUpdates, updatedAt: now });
  }
  await batch.commit();

  try {
    await logAudit({
      actorUid: caller.uid,
      targetUid: uid,
      action: AuditAction.USER_UPDATED,
      details: {
        rollNumber: normalizedRollNumber,
        fields: Object.keys(updates),
        mode: "upsert",
        createdBy: caller.uid,
      },
    });
  } catch (err) {
    console.error("Failed to write audit log for student upsert.", err);
  }

  return {
    uid,
    email: (existing.email as string) || null,
    username: updates.username || (existing.username as string) || null,
    name: updates.name || (existing.name as string) || null,
    rollNumber: normalizedRollNumber,
    tradeId: updates.tradeId || (existing.tradeId as string) || null,
    batchId: updates.batchId || (existing.batchId as string) || null,
    status: updates.status || (existing.status as string) || null,
    updated: true,
  };
}

export async function provisionStudent(
  caller: AppUser,
  row: ProvisionStudentRow,
  options: { checkTradeBatchExists?: boolean; mode?: "create" | "upsert" } = {},
): Promise<ProvisionStudentResult> {
  const checkTradeBatchExists = Boolean(options && options.checkTradeBatchExists);
  const mode = options && options.mode === "upsert" ? "upsert" : "create";
  const {
    name,
    tradeId,
    batchId,
    rollNumber,
    deviceUserId,
    status,
    username,
  } = row || {};

  if (!name || typeof name !== "string" || name.trim().length === 0) {
    throw new HttpsError("invalid-argument", "Name is required.");
  }
  const normalizedName = name.trim();

  if (!tradeId || typeof tradeId !== "string" || tradeId.trim().length === 0) {
    throw new HttpsError("invalid-argument", "Trade ID is required.");
  }

  if (!batchId || typeof batchId !== "string" || batchId.trim().length === 0) {
    throw new HttpsError("invalid-argument", "Batch ID is required.");
  }

  if (!rollNumber || typeof rollNumber !== "string" || rollNumber.trim().length === 0) {
    throw new HttpsError("invalid-argument", "Roll number is required.");
  }
  const normalizedRollNumber = rollNumber.trim().toUpperCase();

  if (deviceUserId && typeof deviceUserId !== "string") {
    throw new HttpsError("invalid-argument", "Device user ID must be a string.");
  }

  let userStatus: string;
  if (status === undefined) {
    userStatus = "ACTIVE";
  } else if (isValidStatus(status as string)) {
    userStatus = status as string;
  } else {
    throw invalidStatusError();
  }

  // Username: supplied value normalized, otherwise derived from the
  // sanitized roll (unique because rolls are unique). Availability is
  // checked BEFORE any Auth user is created.
  const sanitizedRollForUsername =
    normalizedRollNumber.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") ||
    "student";
  const normalizedUsername =
    username !== undefined && username !== null && String(username).trim() !== ""
      ? normalizeUsername(username)
      : sanitizedRollForUsername;
  validateUsernameFormat(normalizedUsername);
  // In upsert mode the username may belong to the existing student being
  // updated; availability (excluding that student) is checked on the
  // update path, or here only when a brand-new student will be created.
  if (mode !== "upsert") {
    await assertUsernameAvailable(normalizedUsername, null);
  }
  const studentOptionalFields = optionalProfileFields(row, {
    dateOfBirth: "Date of birth",
    admissionDate: "Admission date",
  });

  if (checkTradeBatchExists) {
    const tradeDoc = await adminDb
      .collection("trades")
      .doc((tradeId as string).trim().toUpperCase())
      .get();
    if (!tradeDoc.exists) {
      throw new HttpsError("not-found", "Specified trade does not exist.");
    }
    const batchDoc = await adminDb.collection("batches").doc((batchId as string).trim()).get();
    if (!batchDoc.exists) {
      throw new HttpsError("not-found", "Specified batch does not exist.");
    }
  }

  const rollNumberSnapshot = await adminDb
    .collection("students")
    .where("rollNumber", "==", normalizedRollNumber)
    .get();

  if (!rollNumberSnapshot.empty) {
    if (mode === "upsert") {
      return updateExistingStudent(caller, rollNumberSnapshot.docs[0], row, normalizedRollNumber, {
        checkTradeBatchExists,
      });
    }
    throw new HttpsError(
      "already-exists",
      `A student with roll number ${normalizedRollNumber} already exists.`,
    );
  }

  if (mode === "upsert") {
    // No existing student with this roll: fall through to creation, but
    // the username still has to be free.
    await assertUsernameAvailable(normalizedUsername, null);
  }

  // Sanitize the derived email local part: real Firebase Auth rejects
  // rolls containing characters such as "/" or spaces, which would fail
  // every such row at createUser. Normal rolls are unaffected.
  const emailRoll =
    normalizedRollNumber.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") ||
    "student";
  const normalizedEmail = `student-${emailRoll}@iti.edu`;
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
    throw new HttpsError("internal", "Failed to create the Authentication account.", err as Error);
  }

  try {
    await adminAuth.setCustomUserClaims(userRecord.uid, { role: "STUDENT" });

    const now = new Date();
    const batch = adminDb.batch();

    batch.create(adminDb.collection("students").doc(userRecord.uid), {
      uid: userRecord.uid,
      name: normalizedName,
      username: normalizedUsername,
      email: normalizedEmail,
      rollNumber: normalizedRollNumber,
      tradeId: (tradeId as string).trim(),
      batchId: (batchId as string).trim(),
      status: userStatus,
      deviceUserId: (deviceUserId as string) || null,
      ...studentOptionalFields,
      createdAt: now,
      updatedAt: now,
    });

    batch.create(adminDb.collection("users").doc(userRecord.uid), {
      uid: userRecord.uid,
      name: normalizedName,
      username: normalizedUsername,
      email: normalizedEmail,
      role: "STUDENT",
      status: userStatus,
      ...(studentOptionalFields.phone ? { phone: studentOptionalFields.phone } : {}),
      ...(studentOptionalFields.address ? { address: studentOptionalFields.address } : {}),
      createdAt: now,
      updatedAt: now,
    });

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

  try {
    await logAudit({
      actorUid: caller.uid,
      targetUid: userRecord.uid,
      action: AuditAction.USER_CREATED,
      details: {
        email: normalizedEmail,
        rollNumber: normalizedRollNumber,
        tradeId: (tradeId as string).trim(),
        batchId: (batchId as string).trim(),
        createdBy: caller.uid,
      },
    });
  } catch (err) {
    console.error("Failed to write audit log for bulk student provisioning.", err);
  }

  return {
    uid: userRecord.uid,
    email: normalizedEmail,
    username: normalizedUsername,
    name: normalizedName,
    rollNumber: normalizedRollNumber,
    tradeId: (tradeId as string).trim(),
    batchId: (batchId as string).trim(),
    status: userStatus,
    notice:
      "Account created. Credential delivery is not configured; the user cannot sign in until a password reset is issued.",
  };
}
