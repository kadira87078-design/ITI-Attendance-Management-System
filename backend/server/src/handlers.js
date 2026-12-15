"use strict";

// All endpoint handlers, ported from backend/functions/src/** (Gen2 callable
// functions). Each handler is `async (ctx) => resultObject` where
// ctx = { data, uid, requireCaller(), requirePrincipal(), ... }.
// Handlers throw HttpError(code, message); server.js maps codes to the
// callable error envelope { error: { status: "UPPER_SNAKE", message } }.
//
// Deviations/fixes relative to the originals (per spec) are noted inline:
// atomic teacher assignments, users-status sync on soft delete, server-side
// markedBy + teacher scope + deterministic IDs for attendance, forced
// teacherUid + assignment scope for permission requests, a NEW
// bulkImportStudents, hashed device sessions for authenticateDevice /
// receiveRfidEvent / processMachineAttendance, and a submission-only
// studentAdditionRequest (the original provisioned an account immediately).

const { randomBytes, createHash, timingSafeEqual } = require("crypto");
const { admin, adminAuth, adminDb } = require("./admin");
const {
  HttpError,
  isValidStatus,
  USER_STATUSES,
  hasPermission,
  getCallerUser,
  requirePrincipal,
  requireTeacherOrAbove,
  requireAnyAuthenticated,
} = require("./authz");
const { logAudit, AuditAction } = require("./audit");
const {
  getTeacherScope,
  hasTeacherScope,
  matchesTeacherScope,
  listStudentsInScope,
  tradeAssignmentId,
  batchAssignmentId,
} = require("./scopes");

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const UID_REGEX = /^[a-zA-Z0-9_-]{6,}$/;

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function trimString(value) {
  if (typeof value === "string") return value.trim();
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

const USERNAME_REGEX = /^[a-z0-9._-]{3,32}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeUsername(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function validateUsernameFormat(username) {
  if (!USERNAME_REGEX.test(username)) {
    throw new HttpError(
      "invalid-argument",
      "Username must be 3-32 characters using lowercase letters, numbers, dot, underscore or hyphen.",
    );
  }
}

function validateDateField(value, label) {
  if (value === undefined || value === null || String(value).trim() === "") return "";
  const v = String(value).trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!match) {
    throw new HttpError("invalid-argument", `${label} must be a valid date (YYYY-MM-DD).`);
  }
  const [, y, m, d] = match.map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new HttpError("invalid-argument", `${label} must be a valid date (YYYY-MM-DD).`);
  }
  return v;
}

async function assertUsernameAvailable(username, excludeUid) {
  const snap = await adminDb.collection("users").where("username", "==", username).limit(5).get();
  if (snap.docs.some((doc) => doc.id !== excludeUid)) {
    throw new HttpError("already-exists", `Username "${username}" is already taken.`);
  }
}

// Loose phone validation shared by create/import: digits, +, spaces,
// dashes and parentheses, with 7-15 digits in total.
function assertLoosePhone(v, label) {
  if (!/^\+?[0-9\s\-()]+$/.test(v)) {
    throw new HttpError("invalid-argument", `${label} must contain digits, +, spaces or dashes (7-15 digits).`);
  }
  const digits = v.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) {
    throw new HttpError("invalid-argument", `${label} must contain 7-15 digits.`);
  }
}

function optionalProfileFields(row, dateFields) {
  const out = {};
  const stringFields = ["phone", "address", "parentGuardianName", "parentGuardianPhone", "joiningDate", "designation"];
  const maxLengths = { phone: 32, parentGuardianPhone: 32, address: 500, parentGuardianName: 120 };
  for (const field of stringFields) {
    if (row && row[field] !== undefined && row[field] !== null) {
      if (typeof row[field] !== "string") {
        throw new HttpError("invalid-argument", `${field} must be a string.`);
      }
      const v = row[field].trim();
      if (maxLengths[field] && v.length > maxLengths[field]) {
        throw new HttpError("invalid-argument", `${field} must be at most ${maxLengths[field]} characters.`);
      }
      if (v) out[field] = v;
    }
  }
  if (out.phone) assertLoosePhone(out.phone, "Phone");
  if (out.parentGuardianPhone) assertLoosePhone(out.parentGuardianPhone, "Parent/guardian phone");
  for (const [field, label] of Object.entries(dateFields || {})) {
    const v = validateDateField(row ? row[field] : undefined, label);
    if (v) out[field] = v;
  }
  return out;
}

function invalidStatusError() {
  return new HttpError(
    "invalid-argument",
    `Invalid status. Allowed values: ${USER_STATUSES.join(", ")}.`,
  );
}

function isAlreadyExistsError(err) {
  if (!err || typeof err !== "object") return false;
  if (err.code === 6 || err.code === "already-exists" || err.code === "ALREADY_EXISTS") {
    return true;
  }
  return /already exists/i.test(String(err.message || ""));
}

function sha256Hex(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

function safeEqualString(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

// Parses a stored device-session expiry (ISO string, epoch ms, Firestore
// Timestamp) to epoch milliseconds, or NaN when unparseable.
function parseExpiryMs(value) {
  if (value === null || value === undefined) return NaN;
  if (typeof value === "number") return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") return Date.parse(value);
  if (typeof value.toDate === "function") {
    try {
      return value.toDate().getTime();
    } catch {
      return NaN;
    }
  }
  if (typeof value._seconds === "number") return value._seconds * 1000;
  return NaN;
}

// Returns the device_sessions document data when the session token hashes to
// an existing, unexpired session bound to deviceId; otherwise null.
async function getValidDeviceSession(deviceId, sessionToken) {
  if (!isNonEmptyString(deviceId) || typeof sessionToken !== "string" || !sessionToken) {
    return null;
  }
  const doc = await adminDb
    .collection("device_sessions")
    .doc(sha256Hex(sessionToken))
    .get();
  if (!doc.exists) return null;
  const data = doc.data() || {};
  if (data.deviceId !== deviceId) return null;
  const expiresMs = parseExpiryMs(data.expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) return null;
  return data;
}

// True when value is a real calendar date in YYYY-MM-DD form (UTC based, as in
// backend/functions/src/utils/dates.ts).
function isValidDateString(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [year, month, day] = value.split("-").map((part) => Number(part));
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

const DEFAULT_TEMP_PASSWORD_LENGTH = 12;

function generateTempPassword(length = DEFAULT_TEMP_PASSWORD_LENGTH) {
  const charset =
    "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*";
  const bytes = randomBytes(length);
  let password = "";
  for (let i = 0; i < length; i++) {
    password += charset[bytes[i] % charset.length];
  }
  return password;
}

function attendanceDocId(studentUid, date, subjectId) {
  return `${studentUid}_${date}_${subjectId || "GENERAL"}`;
}

// Replica of findDuplicateAttendance() in attendance/preventDuplicates.ts.
async function findDuplicateAttendance(query) {
  const baseQuery = adminDb
    .collection("attendance_records")
    .where("studentUid", "==", query.studentUid)
    .where("date", "==", query.date);

  const snapshot = await baseQuery.get();

  for (const doc of snapshot.docs) {
    if (query.excludeRecordId && doc.id === query.excludeRecordId) {
      continue;
    }
    const data = doc.data();
    if (query.subjectId !== undefined && data.subjectId !== query.subjectId) {
      continue;
    }
    return { recordId: doc.id, data };
  }

  return null;
}

async function hasDuplicateAttendance(query) {
  return (await findDuplicateAttendance(query)) !== null;
}

function normalizeFirestoreValue(value) {
  if (value && typeof value.toDate === "function") {
    try {
      return value.toDate().toISOString();
    } catch {
      return value;
    }
  }
  if (Array.isArray(value)) {
    return value.map(normalizeFirestoreValue);
  }
  if (value && typeof value === "object") {
    if (typeof value._seconds === "number" && typeof value._nanoseconds === "number") {
      return new Date(value._seconds * 1000).toISOString();
    }
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = normalizeFirestoreValue(v);
      }
      return out;
    }
  }
  return value;
}

// ---------------------------------------------------------------------------
// Account status synchronization (port of users/accountStatus.ts)
// ---------------------------------------------------------------------------

async function applyAccountStatus(targetUid, status, options = {}) {
  const userRef = adminDb.collection("users").doc(targetUid);
  const studentRef = adminDb.collection("students").doc(targetUid);
  const teacherRef = adminDb.collection("teachers").doc(targetUid);

  const [userDoc, studentDoc, teacherDoc] = await Promise.all([
    userRef.get(),
    studentRef.get(),
    teacherRef.get(),
  ]);

  if (!userDoc.exists && options.requireProfile !== false) {
    throw new HttpError("not-found", "User profile not found.");
  }

  const disabled = status !== "ACTIVE";

  await adminAuth.updateUser(targetUid, { disabled });
  if (disabled) {
    try {
      await adminAuth.revokeRefreshTokens(targetUid);
    } catch (err) {
      console.error("Failed to revoke refresh tokens.", err);
    }
  }

  const now = new Date();
  const batch = adminDb.batch();

  if (userDoc.exists) {
    batch.update(userRef, { status, updatedAt: now });
  }
  if (studentDoc.exists) {
    batch.update(studentRef, { status, updatedAt: now });
  }
  if (teacherDoc.exists) {
    batch.update(teacherRef, { status, updatedAt: now });
  }

  if (userDoc.exists || studentDoc.exists || teacherDoc.exists) {
    await batch.commit();
  }

  const role = userDoc.exists ? ((userDoc.data() || {}).role || null) : null;

  return { uid: targetUid, status, role };
}

// ---------------------------------------------------------------------------
// Provisioning (shared by createStudent/createTeacher and bulk import)
// ---------------------------------------------------------------------------

// Upsert path for bulk import: the roll number already exists, so update
// only the non-empty fields supplied in the row. Roll number, uid and the
// login email are never changed; empty values never erase stored data.
async function updateExistingStudent(caller, existingDoc, row, normalizedRollNumber, options = {}) {
  const checkTradeBatchExists = Boolean(options && options.checkTradeBatchExists);
  const existing = existingDoc.data() || {};
  const uid = existingDoc.id;
  const updates = {};

  const assignString = (field, value) => {
    if (value !== undefined && value !== null && String(value).trim() !== "") {
      updates[field] = String(value).trim();
    }
  };

  if (row.name !== undefined && row.name !== null && String(row.name).trim() !== "") {
    updates.name = String(row.name).trim();
  }
  assignString("tradeId", row.tradeId);
  assignString("batchId", row.batchId);
  if (row.deviceUserId !== undefined && row.deviceUserId !== null) {
    if (typeof row.deviceUserId !== "string") {
      throw new HttpError("invalid-argument", "Device user ID must be a string.");
    }
    if (row.deviceUserId.trim() !== "") updates.deviceUserId = row.deviceUserId.trim();
  }
  if (row.status !== undefined && row.status !== null && String(row.status).trim() !== "") {
    if (!isValidStatus(row.status)) throw invalidStatusError();
    updates.status = row.status;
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
      const tradeDoc = await adminDb.collection("trades").doc(updates.tradeId.toUpperCase()).get();
      if (!tradeDoc.exists) {
        throw new HttpError("not-found", "Specified trade does not exist.");
      }
    }
    if (updates.batchId) {
      const batchDoc = await adminDb.collection("batches").doc(updates.batchId).get();
      if (!batchDoc.exists) {
        throw new HttpError("not-found", "Specified batch does not exist.");
      }
    }
  }

  const now = new Date();
  const batch = adminDb.batch();
  batch.update(adminDb.collection("students").doc(uid), { ...updates, updatedAt: now });

  const userUpdates = {};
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
    email: existing.email || null,
    username: updates.username || existing.username || null,
    name: updates.name || existing.name || null,
    rollNumber: normalizedRollNumber,
    tradeId: updates.tradeId || existing.tradeId || null,
    batchId: updates.batchId || existing.batchId || null,
    status: updates.status || existing.status || null,
    updated: true,
  };
}

async function provisionStudent(caller, row, options = {}) {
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
    phone,
    address,
    dateOfBirth,
    admissionDate,
    parentGuardianName,
    parentGuardianPhone,
  } = row || {};

  if (!name || typeof name !== "string" || name.trim().length === 0) {
    throw new HttpError("invalid-argument", "Name is required.");
  }
  const normalizedName = name.trim();

  if (!tradeId || typeof tradeId !== "string" || tradeId.trim().length === 0) {
    throw new HttpError("invalid-argument", "Trade ID is required.");
  }

  if (!batchId || typeof batchId !== "string" || batchId.trim().length === 0) {
    throw new HttpError("invalid-argument", "Batch ID is required.");
  }

  if (!rollNumber || typeof rollNumber !== "string" || rollNumber.trim().length === 0) {
    throw new HttpError("invalid-argument", "Roll number is required.");
  }
  const normalizedRollNumber = rollNumber.trim().toUpperCase();

  if (deviceUserId && typeof deviceUserId !== "string") {
    throw new HttpError("invalid-argument", "Device user ID must be a string.");
  }

  let userStatus;
  if (status === undefined) {
    userStatus = "ACTIVE";
  } else if (isValidStatus(status)) {
    userStatus = status;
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
      .doc(tradeId.trim().toUpperCase())
      .get();
    if (!tradeDoc.exists) {
      throw new HttpError("not-found", "Specified trade does not exist.");
    }
    const batchDoc = await adminDb.collection("batches").doc(batchId.trim()).get();
    if (!batchDoc.exists) {
      throw new HttpError("not-found", "Specified batch does not exist.");
    }
  }

  const rollNumberSnapshot = await adminDb
    .collection("students")
    .where("rollNumber", "==", normalizedRollNumber)
    .get();

  if (!rollNumberSnapshot.empty) {
    if (mode === "upsert") {
      return updateExistingStudent(
        caller,
        rollNumberSnapshot.docs[0],
        row,
        normalizedRollNumber,
        { checkTradeBatchExists },
      );
    }
    throw new HttpError(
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

  let userRecord;
  try {
    userRecord = await adminAuth.createUser({
      email: normalizedEmail,
      emailVerified: false,
      displayName: normalizedName,
      password: tempPassword,
      disabled: false,
    });
  } catch (err) {
    if (err && typeof err === "object" && err.code === "auth/email-already-exists") {
      throw new HttpError(
        "already-exists",
        `An account with email ${normalizedEmail} already exists.`,
      );
    }
    throw new HttpError("internal", "Failed to create the Authentication account.");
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
      tradeId: tradeId.trim(),
      batchId: batchId.trim(),
      status: userStatus,
      deviceUserId: deviceUserId || null,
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
    if (err instanceof HttpError) {
      throw err;
    }
    throw new HttpError(
      "internal",
      "Failed to complete student provisioning. The Authentication user was rolled back.",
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
        tradeId: tradeId.trim(),
        batchId: batchId.trim(),
        createdBy: caller.uid,
      },
    });
  } catch (err) {
    console.error("Failed to write audit log for createStudent.", err);
  }

  return {
    uid: userRecord.uid,
    email: normalizedEmail,
    username: normalizedUsername,
    name: normalizedName,
    rollNumber: normalizedRollNumber,
    tradeId: tradeId.trim(),
    batchId: batchId.trim(),
    status: userStatus,
    notice:
      "Account created. Credential delivery is not configured; the user cannot sign in until a password reset is issued.",
  };
}

async function provisionTeacher(caller, row) {
  const { name, tradeId, batchId, status, username, phone, address, joiningDate, designation } =
    row || {};

  if (!name || typeof name !== "string" || name.trim().length === 0) {
    throw new HttpError("invalid-argument", "Name is required.");
  }
  const normalizedName = name.trim();

  let userStatus;
  if (status === undefined) {
    userStatus = "ACTIVE";
  } else if (isValidStatus(status)) {
    userStatus = status;
  } else {
    throw invalidStatusError();
  }

  const normalizedEmail = `teacher-${normalizedName.toLowerCase().replace(/\s+/g, ".")}@iti.edu`;

  // Username defaults to the derived email local part; availability is
  // checked before any Auth user is created.
  const normalizedUsername =
    username !== undefined && username !== null && String(username).trim() !== ""
      ? normalizeUsername(username)
      : normalizedEmail.split("@")[0];
  validateUsernameFormat(normalizedUsername);
  await assertUsernameAvailable(normalizedUsername, null);
  const teacherOptionalFields = optionalProfileFields(row, { joiningDate: "Joining date" });

  let userRecord;
  try {
    userRecord = await adminAuth.createUser({
      email: normalizedEmail,
      emailVerified: false,
      displayName: normalizedName,
      password: generateTempPassword(),
      disabled: false,
    });
  } catch (err) {
    if (err && typeof err === "object" && err.code === "auth/email-already-exists") {
      throw new HttpError(
        "already-exists",
        `An account with email ${normalizedEmail} already exists.`,
      );
    }
    throw new HttpError("internal", "Failed to create the Authentication account.");
  }

  const teacherId = userRecord.uid;

  try {
    await adminAuth.setCustomUserClaims(teacherId, { role: "TEACHER" });

    const now = new Date();
    const batch = adminDb.batch();

    batch.create(adminDb.collection("teachers").doc(teacherId), {
      uid: teacherId,
      name: normalizedName,
      username: normalizedUsername,
      email: normalizedEmail,
      tradeId: tradeId ? trimString(tradeId) : "",
      batchId: batchId ? batchId.trim() : "",
      status: userStatus,
      ...teacherOptionalFields,
      createdAt: now,
      updatedAt: now,
    });

    batch.create(adminDb.collection("users").doc(teacherId), {
      uid: teacherId,
      name: normalizedName,
      username: normalizedUsername,
      email: normalizedEmail,
      role: "TEACHER",
      status: userStatus,
      ...(teacherOptionalFields.phone ? { phone: teacherOptionalFields.phone } : {}),
      ...(teacherOptionalFields.address ? { address: teacherOptionalFields.address } : {}),
      createdAt: now,
      updatedAt: now,
    });

    await batch.commit();
  } catch (err) {
    try {
      await adminAuth.deleteUser(teacherId);
    } catch {
      // Best-effort rollback; original error is re-thrown below.
    }
    if (err instanceof HttpError) {
      throw err;
    }
    throw new HttpError(
      "internal",
      "Failed to complete teacher provisioning. The Authentication user was rolled back.",
    );
  }

  try {
    await logAudit({
      actorUid: caller.uid,
      targetUid: teacherId,
      action: AuditAction.USER_CREATED,
      details: {
        email: normalizedEmail,
        name: normalizedName,
        tradeId: tradeId || "",
        batchId: batchId || "",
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
    name: normalizedName,
    status: userStatus,
    notice:
      "Account created. Credential delivery is not configured; the user cannot sign in until a password reset is issued.",
  };
}

// ---------------------------------------------------------------------------
// Trades
// ---------------------------------------------------------------------------

async function createTrade(ctx) {
  const caller = await ctx.requirePrincipal();
  const { code, name, fullName, level, capacity, status } = ctx.data || {};

  if (!code || typeof code !== "string" || code.trim().length === 0) {
    throw new HttpError("invalid-argument", "Trade code is required.");
  }
  const normalizedCode = code.trim().toUpperCase();

  if (!name || typeof name !== "string" || name.trim().length === 0) {
    throw new HttpError("invalid-argument", "Trade name is required.");
  }
  const normalizedName = name.trim();

  const tradeSnapshot = await adminDb
    .collection("trades")
    .where("code", "==", normalizedCode)
    .get();
  if (!tradeSnapshot.empty) {
    throw new HttpError(
      "already-exists",
      `A trade with code ${normalizedCode} already exists.`,
    );
  }

  const tradeLevel = level ? trimString(level) : "Foundation";
  const tradeCapacity = capacity !== undefined ? Math.max(1, capacity) : 50;
  const tradeStatus = status ? trimString(status) : "ACTIVE";

  const tradeId = normalizedCode;
  const now = new Date();

  await adminDb.collection("trades").doc(tradeId).set({
    code: normalizedCode,
    name: normalizedName,
    fullName: fullName ? trimString(fullName) : normalizedName,
    level: tradeLevel,
    capacity: tradeCapacity,
    status: tradeStatus,
    createdAt: now,
    updatedAt: now,
  });

  const studentsInTrade = await adminDb
    .collection("students")
    .where("tradeId", "==", normalizedCode)
    .get();

  const currentEnrollment = studentsInTrade.size;
  const overCapacity = tradeCapacity < currentEnrollment;

  await logAudit({
    actorUid: caller.uid,
    targetUid: tradeId,
    action: AuditAction.USER_CREATED,
    details: {
      tradeCode: normalizedCode,
      tradeName: normalizedName,
      requestedCapacity: tradeCapacity,
      currentEnrollment,
      overCapacity,
      createdBy: caller.uid,
    },
  });

  return {
    id: tradeId,
    code: normalizedCode,
    name: normalizedName,
    fullName: fullName ? trimString(fullName) : normalizedName,
    level: tradeLevel,
    capacity: tradeCapacity,
    status: tradeStatus,
    notice: overCapacity
      ? `Trade created with capacity ${tradeCapacity} but ${currentEnrollment} students already enrolled (over capacity).`
      : `Trade created successfully with capacity ${tradeCapacity}.`,
  };
}

async function updateTrade(ctx) {
  const caller = await ctx.requirePrincipal();
  const { tradeId, name, fullName, level, capacity, status } = ctx.data || {};

  if (!tradeId || typeof tradeId !== "string" || tradeId.trim().length === 0) {
    throw new HttpError("invalid-argument", "Trade ID is required.");
  }
  const normalizedTradeId = tradeId.trim().toUpperCase();

  const tradeRef = adminDb.collection("trades").doc(normalizedTradeId);
  const tradeDoc = await tradeRef.get();
  if (!tradeDoc.exists) {
    throw new HttpError("not-found", "Trade not found.");
  }

  const now = new Date();
  const updateData = { updatedAt: now };

  if (name !== undefined && typeof name === "string" && name.trim().length > 0) {
    updateData.name = name.trim();
  }
  if (fullName !== undefined && typeof fullName === "string" && fullName.trim().length > 0) {
    updateData.fullName = fullName.trim();
  }
  if (level !== undefined && typeof level === "string" && level.trim().length > 0) {
    updateData.level = level.trim();
  }
  if (capacity !== undefined) {
    updateData.capacity = Math.max(1, capacity);
  }
  if (status !== undefined) {
    updateData.status = trimString(status);
  }

  await tradeRef.update(updateData);

  let currentEnrollment = 0;
  let capacityWarning = "";
  if (capacity !== undefined) {
    const studentsInTrade = await adminDb
      .collection("students")
      .where("tradeId", "==", normalizedTradeId)
      .get();
    currentEnrollment = studentsInTrade.size;
    if (capacity < currentEnrollment) {
      capacityWarning = `Trade capacity reduced to ${capacity} but ${currentEnrollment} students are already enrolled.`;
    }
  }

  await logAudit({
    actorUid: caller.uid,
    targetUid: normalizedTradeId,
    action: AuditAction.USER_CREATED,
    details: {
      tradeId: normalizedTradeId,
      updatedFields: Object.keys(ctx.data || {}),
      capacityChanged: capacity !== undefined,
      currentEnrollment,
      capacityWarning,
      updatedBy: caller.uid,
    },
  });

  const tradeSnapshot = await tradeRef.get();
  const tradeData = tradeSnapshot.data() || {};

  return {
    id: normalizedTradeId,
    code: tradeData.code,
    name: tradeData.name,
    fullName: tradeData.fullName,
    level: tradeData.level,
    capacity: tradeData.capacity,
    status: tradeData.status,
    notice: capacityWarning || "Trade updated successfully.",
  };
}

// ---------------------------------------------------------------------------
// Batches
// ---------------------------------------------------------------------------

function batchIdFromName(name) {
  return name.toUpperCase().replace(/\s+/g, "_");
}

async function createBatch(ctx) {
  const caller = await ctx.requirePrincipal();
  const { name, tradeId, academicYear, status } = ctx.data || {};

  if (!name || typeof name !== "string" || name.trim().length === 0) {
    throw new HttpError("invalid-argument", "Batch name is required.");
  }

  const normalizedName = name.trim();
  const normalizedAcademicYear =
    academicYear && typeof academicYear === "string" && academicYear.trim().length > 0
      ? academicYear.trim()
      : `${new Date().getFullYear()}-${new Date().getFullYear() + 1}`;
  const normalizedTradeId = tradeId ? trimString(tradeId).toUpperCase() : "";

  let batchStatus = "ACTIVE";
  if (status !== undefined) {
    if (!isValidStatus(status)) {
      throw invalidStatusError();
    }
    batchStatus = status;
  }

  if (normalizedTradeId) {
    const tradeDoc = await adminDb.collection("trades").doc(normalizedTradeId).get();
    if (!tradeDoc.exists) {
      throw new HttpError("not-found", "Specified trade does not exist.");
    }
    const tradeStatus = (tradeDoc.data() || {}).status;
    if (tradeStatus && tradeStatus !== "ACTIVE") {
      throw new HttpError("failed-precondition", "Specified trade is not active.");
    }
  }

  const batchId = batchIdFromName(normalizedName);
  const batchRef = adminDb.collection("batches").doc(batchId);
  const existing = await batchRef.get();
  if (existing.exists) {
    throw new HttpError(
      "already-exists",
      `A batch named ${normalizedName} already exists.`,
    );
  }

  const now = new Date();
  try {
    await batchRef.create({
      name: normalizedName,
      tradeId: normalizedTradeId,
      academicYear: normalizedAcademicYear,
      status: batchStatus,
      createdAt: now,
      updatedAt: now,
    });
  } catch (err) {
    if (isAlreadyExistsError(err)) {
      throw new HttpError(
        "already-exists",
        `A batch named ${normalizedName} already exists.`,
      );
    }
    throw new HttpError("internal", "Failed to create the batch.");
  }

  await logAudit({
    actorUid: caller.uid,
    targetUid: batchId,
    action: AuditAction.BATCH_CREATED,
    details: {
      batchName: normalizedName,
      academicYear: normalizedAcademicYear,
      tradeId: normalizedTradeId,
      createdBy: caller.uid,
    },
  });

  return {
    id: batchId,
    name: normalizedName,
    tradeId: normalizedTradeId,
    academicYear: normalizedAcademicYear,
    status: batchStatus,
    notice: "Batch created successfully.",
  };
}

async function updateBatch(ctx) {
  const caller = await ctx.requirePrincipal();
  const { batchId, name, tradeId, academicYear, status } = ctx.data || {};

  if (!batchId || typeof batchId !== "string" || batchId.trim().length === 0) {
    throw new HttpError("invalid-argument", "Batch ID is required.");
  }
  const normalizedBatchId = batchId.trim();

  const batchRef = adminDb.collection("batches").doc(normalizedBatchId);
  const batchDoc = await batchRef.get();
  if (!batchDoc.exists) {
    throw new HttpError("not-found", "Batch not found.");
  }

  const updateData = { updatedAt: new Date() };

  if (name !== undefined && typeof name === "string" && name.trim().length > 0) {
    updateData.name = name.trim();
  }
  if (tradeId !== undefined && typeof tradeId === "string" && tradeId.trim().length > 0) {
    const tradeCheck = await adminDb
      .collection("trades")
      .doc(tradeId.trim().toUpperCase())
      .get();
    if (!tradeCheck.exists) {
      throw new HttpError("not-found", "Trade not found.");
    }
    updateData.tradeId = tradeId.trim();
  }
  if (academicYear !== undefined && typeof academicYear === "string" && academicYear.trim().length > 0) {
    updateData.academicYear = academicYear.trim();
  }
  if (status !== undefined) {
    if (!isValidStatus(status)) {
      throw invalidStatusError();
    }
    updateData.status = status;
  }

  await batchRef.update(updateData);

  const updatedSnapshot = await batchRef.get();
  const updatedData = updatedSnapshot.data() || {};

  await logAudit({
    actorUid: caller.uid,
    targetUid: normalizedBatchId,
    action: AuditAction.USER_STATUS_CHANGED,
    details: {
      batchId: normalizedBatchId,
      updatedFields: Object.keys(ctx.data || {}),
      statusChanged: status !== undefined,
      updatedBy: caller.uid,
    },
  });

  return {
    id: normalizedBatchId,
    name: updatedData.name,
    tradeId: updatedData.tradeId,
    academicYear: updatedData.academicYear,
    status: updatedData.status,
    notice: "Batch updated successfully.",
  };
}

// ---------------------------------------------------------------------------
// Subjects
// ---------------------------------------------------------------------------

async function createSubject(ctx) {
  const caller = await ctx.requirePrincipal();
  const { code, name, tradeId, classBatchId, level, status } = ctx.data || {};

  if (!code || typeof code !== "string" || code.trim().length === 0) {
    throw new HttpError("invalid-argument", "Subject code is required.");
  }
  const normalizedCode = code.trim().toUpperCase();

  if (!name || typeof name !== "string" || name.trim().length === 0) {
    throw new HttpError("invalid-argument", "Subject name is required.");
  }
  const normalizedName = name.trim();

  const subjectSnapshot = await adminDb
    .collection("subjects")
    .where("code", "==", normalizedCode)
    .get();
  if (!subjectSnapshot.empty) {
    throw new HttpError(
      "already-exists",
      `A subject with code ${normalizedCode} already exists.`,
    );
  }

  // The original first looked up trades/{normalizedCode} (unused) and then
  // trades/{tradeId}; only the tradeId lookup has an effect, so it is the
  // one ported. A missing tradeId simply fails that existence check.
  if (!tradeId || typeof tradeId !== "string" || tradeId.trim().length === 0) {
    throw new HttpError("not-found", "Specified trade does not exist.");
  }
  const tradeCheck = await adminDb.collection("trades").doc(tradeId.trim()).get();
  if (!tradeCheck.exists) {
    throw new HttpError("not-found", "Specified trade does not exist.");
  }

  const subjectLevel = level ? trimString(level) : "General";
  const subjectStatus = status ? trimString(status) : "ACTIVE";
  const subjectId = normalizedCode;
  const now = new Date();

  await adminDb.collection("subjects").doc(subjectId).set({
    code: normalizedCode,
    name: normalizedName,
    tradeId: tradeId.trim(),
    classBatchId: classBatchId ? trimString(classBatchId) : "",
    level: subjectLevel,
    status: subjectStatus,
    createdAt: now,
    updatedAt: now,
  });

  await logAudit({
    actorUid: caller.uid,
    targetUid: subjectId,
    action: AuditAction.USER_CREATED,
    details: {
      subjectCode: normalizedCode,
      subjectName: normalizedName,
      tradeId: tradeId.trim(),
      classBatchId: classBatchId || "",
      createdBy: caller.uid,
    },
  });

  return {
    id: subjectId,
    code: normalizedCode,
    name: normalizedName,
    tradeId: tradeId.trim(),
    classBatchId: classBatchId || "",
    level: subjectLevel,
    status: subjectStatus,
    notice: "Subject created successfully.",
  };
}

async function updateSubject(ctx) {
  const caller = await ctx.requirePrincipal();
  const { subjectId, name, classBatchId, level, status } = ctx.data || {};

  if (!subjectId || typeof subjectId !== "string" || subjectId.trim().length === 0) {
    throw new HttpError("invalid-argument", "Subject ID is required.");
  }
  const normalizedSubjectId = subjectId.trim().toUpperCase();

  const subjectRef = adminDb.collection("subjects").doc(normalizedSubjectId);
  const subjectDoc = await subjectRef.get();
  if (!subjectDoc.exists) {
    throw new HttpError("not-found", "Subject not found.");
  }

  const updateData = { updatedAt: new Date() };

  if (name !== undefined && typeof name === "string" && name.trim().length > 0) {
    updateData.name = name.trim();
  }
  if (classBatchId !== undefined && typeof classBatchId === "string" && classBatchId.trim().length > 0) {
    updateData.classBatchId = classBatchId.trim();
  }
  if (level !== undefined && typeof level === "string" && level.trim().length > 0) {
    updateData.level = level.trim();
  }
  if (status !== undefined) {
    if (!isValidStatus(status)) {
      throw invalidStatusError();
    }
    updateData.status = status;
  }

  await subjectRef.update(updateData);

  const updatedSnapshot = await subjectRef.get();
  const updatedData = updatedSnapshot.data() || {};

  await logAudit({
    actorUid: caller.uid,
    targetUid: normalizedSubjectId,
    action: AuditAction.USER_STATUS_CHANGED,
    details: {
      subjectId: normalizedSubjectId,
      updatedFields: Object.keys(ctx.data || {}),
      statusChanged: status !== undefined,
      updatedBy: caller.uid,
    },
  });

  return {
    id: normalizedSubjectId,
    code: updatedData.code,
    name: updatedData.name,
    tradeId: updatedData.tradeId,
    classBatchId: updatedData.classBatchId,
    level: updatedData.level,
    status: updatedData.status,
    notice: "Subject updated successfully.",
  };
}

async function deactivateSubject(ctx) {
  const caller = await ctx.requirePrincipal();
  const { subjectId } = ctx.data || {};

  if (!subjectId || typeof subjectId !== "string" || subjectId.trim().length === 0) {
    throw new HttpError("invalid-argument", "Subject ID is required.");
  }
  const normalizedSubjectId = subjectId.trim().toUpperCase();

  const subjectRef = adminDb.collection("subjects").doc(normalizedSubjectId);
  const subjectDoc = await subjectRef.get();
  if (!subjectDoc.exists) {
    throw new HttpError("not-found", "Subject not found.");
  }

  await subjectRef.update({
    status: "INACTIVE",
    updatedAt: new Date(),
  });

  await logAudit({
    actorUid: caller.uid,
    targetUid: normalizedSubjectId,
    action: AuditAction.USER_STATUS_CHANGED,
    details: {
      subjectId: normalizedSubjectId,
      previousStatus: "ACTIVE",
      newStatus: "INACTIVE",
      deactivatedBy: caller.uid,
    },
  });

  const dataBefore = subjectDoc.data() || {};
  return {
    id: normalizedSubjectId,
    code: dataBefore.code,
    name: dataBefore.name,
    status: "INACTIVE",
    notice: "Subject deactivated successfully.",
  };
}

// ---------------------------------------------------------------------------
// Teacher assignments (atomic: assignment + teacher profile in one batch)
// ---------------------------------------------------------------------------

async function assignTeacherToBatch(ctx) {
  const caller = await ctx.requirePrincipal();
  const { teacherUid, batchId } = ctx.data || {};

  if (!teacherUid || typeof teacherUid !== "string" || teacherUid.trim().length === 0) {
    throw new HttpError("invalid-argument", "Teacher UID is required.");
  }
  if (!batchId || typeof batchId !== "string" || batchId.trim().length === 0) {
    throw new HttpError("invalid-argument", "Batch ID is required.");
  }

  const normalizedTeacherUid = teacherUid.trim();
  const normalizedBatchId = batchId.trim();

  const batchDoc = await adminDb.collection("batches").doc(normalizedBatchId).get();
  if (!batchDoc.exists) {
    throw new HttpError("not-found", "Batch not found.");
  }

  const teacherRef = adminDb.collection("teachers").doc(normalizedTeacherUid);
  const teacherDoc = await teacherRef.get();
  if (!teacherDoc.exists) {
    throw new HttpError("not-found", "Teacher not found.");
  }

  const assignmentRef = adminDb
    .collection("teacher_assignments")
    .doc(batchAssignmentId(normalizedTeacherUid, normalizedBatchId));

  const existingDoc = await assignmentRef.get();
  if (existingDoc.exists) {
    throw new HttpError(
      "already-exists",
      "This teacher is already assigned to this batch.",
    );
  }

  const now = new Date();
  try {
    const batch = adminDb.batch();
    batch.create(assignmentRef, {
      teacherUid: normalizedTeacherUid,
      batchId: normalizedBatchId,
      createdAt: now,
    });
    batch.update(teacherRef, { batchId: normalizedBatchId });
    await batch.commit();
  } catch (err) {
    if (isAlreadyExistsError(err)) {
      throw new HttpError(
        "already-exists",
        "This teacher is already assigned to this batch.",
      );
    }
    throw new HttpError("internal", "Failed to assign the teacher to the batch.");
  }

  await logAudit({
    actorUid: caller.uid,
    targetUid: `${normalizedTeacherUid}-${normalizedBatchId}`,
    action: AuditAction.ROLE_ASSIGNED,
    details: {
      teacherUid: normalizedTeacherUid,
      batchId: normalizedBatchId,
      assignedBy: caller.uid,
    },
  });

  return {
    batchId: normalizedBatchId,
    teacherUid: normalizedTeacherUid,
    notice: "Teacher assigned to batch successfully.",
  };
}

async function assignTeacherToTrade(ctx) {
  const caller = await ctx.requirePrincipal();
  const { teacherUid, tradeId } = ctx.data || {};

  if (!teacherUid || typeof teacherUid !== "string" || teacherUid.trim().length === 0) {
    throw new HttpError("invalid-argument", "Teacher UID is required.");
  }
  if (!tradeId || typeof tradeId !== "string" || tradeId.trim().length === 0) {
    throw new HttpError("invalid-argument", "Trade ID is required.");
  }

  const normalizedTradeId = tradeId.trim().toUpperCase();
  const normalizedTeacherUid = teacherUid.trim();

  const tradeDoc = await adminDb.collection("trades").doc(normalizedTradeId).get();
  if (!tradeDoc.exists) {
    throw new HttpError("not-found", "Trade not found.");
  }

  const teacherRef = adminDb.collection("teachers").doc(normalizedTeacherUid);
  const teacherDoc = await teacherRef.get();
  if (!teacherDoc.exists) {
    throw new HttpError("not-found", "Teacher not found.");
  }

  const assignmentRef = adminDb
    .collection("teacher_assignments")
    .doc(tradeAssignmentId(normalizedTeacherUid, normalizedTradeId));

  const existingDoc = await assignmentRef.get();
  if (existingDoc.exists) {
    throw new HttpError(
      "already-exists",
      "This teacher is already assigned to this trade.",
    );
  }

  const now = new Date();
  try {
    const batch = adminDb.batch();
    batch.create(assignmentRef, {
      teacherUid: normalizedTeacherUid,
      tradeId: normalizedTradeId,
      createdAt: now,
    });
    batch.update(teacherRef, { tradeId: normalizedTradeId });
    await batch.commit();
  } catch (err) {
    if (isAlreadyExistsError(err)) {
      throw new HttpError(
        "already-exists",
        "This teacher is already assigned to this trade.",
      );
    }
    throw new HttpError("internal", "Failed to assign the teacher to the trade.");
  }

  await logAudit({
    actorUid: caller.uid,
    targetUid: `${normalizedTeacherUid}-${normalizedTradeId}`,
    action: AuditAction.ROLE_ASSIGNED,
    details: {
      teacherUid: normalizedTeacherUid,
      tradeId: normalizedTradeId,
      assignedBy: caller.uid,
    },
  });

  return {
    tradeId: normalizedTradeId,
    teacherUid: normalizedTeacherUid,
    notice: "Teacher assigned to trade successfully.",
  };
}

async function removeTeacherAssignment(ctx) {
  const caller = await ctx.requirePrincipal();
  const { teacherUid, tradeId, batchId } = ctx.data || {};

  if (!teacherUid || typeof teacherUid !== "string" || teacherUid.trim().length === 0) {
    throw new HttpError("invalid-argument", "Teacher UID is required.");
  }

  const normalizedTeacherUid = teacherUid.trim();
  const teacherRef = adminDb.collection("teachers").doc(normalizedTeacherUid);
  const assignmentRef = adminDb.collection("teacher_assignments");

  const refsToDelete = [];
  const profileUpdate = {};
  const auditEntries = [];

  if (isNonEmptyString(tradeId)) {
    const normalizedTradeId = tradeId.trim().toUpperCase();
    const existingSnapshot = await assignmentRef
      .where("teacherUid", "==", normalizedTeacherUid)
      .where("tradeId", "==", normalizedTradeId)
      .get();

    if (!existingSnapshot.empty) {
      refsToDelete.push(existingSnapshot.docs[0].ref);
      profileUpdate.tradeId = "";
      auditEntries.push({
        targetUid: `${normalizedTeacherUid}-${normalizedTradeId}`,
        details: {
          teacherUid: normalizedTeacherUid,
          tradeId: normalizedTradeId,
          removedBy: caller.uid,
          action: "ASSIGNMENT_REMOVED",
        },
      });
    }
  }

  if (isNonEmptyString(batchId)) {
    const normalizedBatchId = batchId.trim();
    const existingSnapshot = await assignmentRef
      .where("teacherUid", "==", normalizedTeacherUid)
      .where("batchId", "==", normalizedBatchId)
      .get();

    if (!existingSnapshot.empty) {
      refsToDelete.push(existingSnapshot.docs[0].ref);
      profileUpdate.batchId = "";
      auditEntries.push({
        targetUid: `${normalizedTeacherUid}-${normalizedBatchId}`,
        details: {
          teacherUid: normalizedTeacherUid,
          batchId: normalizedBatchId,
          removedBy: caller.uid,
          action: "ASSIGNMENT_REMOVED",
        },
      });
    }
  }

  const tradeSpecified = isNonEmptyString(tradeId);
  const batchSpecified = isNonEmptyString(batchId);

  if (!tradeSpecified && !batchSpecified) {
    throw new HttpError(
      "invalid-argument",
      "Either tradeId or batchId must be provided.",
    );
  }

  if (refsToDelete.length > 0) {
    try {
      const batch = adminDb.batch();
      for (const ref of refsToDelete) {
        batch.delete(ref);
      }
      batch.update(teacherRef, profileUpdate);
      await batch.commit();
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError("internal", "Failed to remove the teacher assignment.");
    }
  }

  for (const entry of auditEntries) {
    await logAudit({
      actorUid: caller.uid,
      targetUid: entry.targetUid,
      action: AuditAction.ROLE_ASSIGNED,
      details: entry.details,
    });
  }

  return {
    success: true,
    message: "Teacher assignment(s) removed successfully.",
  };
}

// ---------------------------------------------------------------------------
// Students / teachers creation
// ---------------------------------------------------------------------------

const createStudent = async (ctx) => {
  const caller = await ctx.requireCaller();
  if (!caller || caller.role !== "PRINCIPAL") {
    throw new HttpError("permission-denied", "Only PRINCIPAL may create students.");
  }
  return provisionStudent(caller, ctx.data || {}, { checkTradeBatchExists: false });
};

const createTeacher = async (ctx) => {
  const caller = await ctx.requirePrincipal();
  return provisionTeacher(caller, ctx.data || {});
};

// ---------------------------------------------------------------------------
// Bulk import (NEW)
// ---------------------------------------------------------------------------

const bulkImportStudents = async (ctx) => {
  const caller = await ctx.requirePrincipal();
  const students = ctx.data ? ctx.data.students : undefined;
  const mode = ctx.data && ctx.data.mode !== undefined ? ctx.data.mode : "create";

  if (mode !== "create" && mode !== "upsert") {
    throw new HttpError("invalid-argument", 'Mode must be "create" or "upsert".');
  }
  if (!Array.isArray(students) || students.length === 0) {
    throw new HttpError("invalid-argument", "At least one student is required.");
  }
  if (students.length > 1000) {
    throw new HttpError("invalid-argument", "Maximum 1000 students per import.");
  }

  const results = [];
  const summary = { total: students.length, created: 0, updated: 0, duplicate: 0, invalid: 0, failed: 0 };
  const seenRolls = new Set();
  const seenUsernames = new Set();

  const push = (entry) => {
    results.push(entry);
    summary[entry.status] += 1;
  };

  for (let index = 0; index < students.length; index++) {
    const row = students[index];
    const echoRoll =
      row && typeof row.rollNumber === "string"
        ? row.rollNumber.trim()
        : row && row.rollNumber !== null && row.rollNumber !== undefined
          ? String(row.rollNumber).trim()
          : "";

    if (!row || typeof row !== "object" || Array.isArray(row)) {
      push({ index, rollNumber: "", status: "invalid", reason: "Student row must be an object." });
      continue;
    }

    let invalidReason = null;
    if (!isNonEmptyString(row.name)) {
      invalidReason = "Name is required.";
    } else if (!isNonEmptyString(row.rollNumber)) {
      invalidReason = "Roll number is required.";
    } else if (!isNonEmptyString(row.tradeId)) {
      invalidReason = "Trade ID is required.";
    } else if (!isNonEmptyString(row.batchId)) {
      invalidReason = "Batch ID is required.";
    } else if (row.status !== undefined && !isValidStatus(row.status)) {
      invalidReason = `Invalid status. Allowed values: ${USER_STATUSES.join(", ")}.`;
    } else if (
      row.email !== undefined &&
      row.email !== null &&
      String(row.email).trim() !== "" &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(row.email).trim())
    ) {
      // Optional in the file: login emails are derived from the roll
      // number, but a supplied address must be a valid email format.
      invalidReason = "Invalid email address.";
    }

    if (invalidReason) {
      push({ index, rollNumber: echoRoll, status: "invalid", reason: invalidReason });
      continue;
    }

    const normalizedRoll = row.rollNumber.trim().toUpperCase();

    let tradeExists = false;
    let batchExists = false;
    let batchTradeId = "";
    try {
      const tradeDoc = await adminDb
        .collection("trades")
        .doc(row.tradeId.trim().toUpperCase())
        .get();
      tradeExists = tradeDoc.exists;
      if (tradeExists) {
        const batchDoc = await adminDb.collection("batches").doc(row.batchId.trim()).get();
        batchExists = batchDoc.exists;
        if (batchExists) batchTradeId = String(batchDoc.data()?.tradeId || "").trim();
      }
    } catch (err) {
      push({
        index,
        rollNumber: echoRoll,
        status: "failed",
        reason: err && err.message ? err.message : "Failed to verify trade or batch.",
      });
      continue;
    }

    if (!tradeExists) {
      push({ index, rollNumber: echoRoll, status: "invalid", reason: "Specified trade does not exist." });
      continue;
    }
    if (!batchExists) {
      push({ index, rollNumber: echoRoll, status: "invalid", reason: "Specified batch does not exist." });
      continue;
    }
    if (batchTradeId && batchTradeId.toUpperCase() !== row.tradeId.trim().toUpperCase()) {
      push({ index, rollNumber: echoRoll, status: "invalid", reason: "Batch does not belong to the selected trade." });
      continue;
    }

    if (seenRolls.has(normalizedRoll)) {
      push({ index, rollNumber: echoRoll, status: "duplicate", reason: "Duplicate roll number within file." });
      continue;
    }
    seenRolls.add(normalizedRoll);

    const rowUsername = normalizeUsername(row.username);
    if (rowUsername) {
      if (seenUsernames.has(rowUsername)) {
        push({ index, rollNumber: echoRoll, status: "duplicate", reason: "Duplicate username within file." });
        continue;
      }
      seenUsernames.add(rowUsername);
    }

    try {
      const provisioned = await provisionStudent(caller, row, {
        checkTradeBatchExists: true,
        mode,
      });
      push({
        index,
        rollNumber: provisioned.rollNumber,
        status: provisioned.updated ? "updated" : "created",
        uid: provisioned.uid,
        email: provisioned.email,
        username: provisioned.username,
      });
    } catch (err) {
      const code = (err && err.code) || "unknown";
      const message = (err && err.message) || "Failed to create student.";
      if (code === "already-exists") {
        push({ index, rollNumber: echoRoll, status: "duplicate", reason: message });
      } else if (code === "invalid-argument" || code === "not-found") {
        push({ index, rollNumber: echoRoll, status: "invalid", reason: message });
      } else {
        push({ index, rollNumber: echoRoll, status: "failed", reason: message });
      }
    }
  }

  return { results, summary };
};

// ---------------------------------------------------------------------------
// Roles and account status
// ---------------------------------------------------------------------------

async function assignRole(ctx) {
  const caller = await ctx.requirePrincipal();
  const { targetUid, role } = ctx.data || {};

  if (!targetUid || typeof targetUid !== "string" || targetUid.trim().length === 0) {
    throw new HttpError("invalid-argument", "Target user UID is required.");
  }

  if (targetUid.trim() === caller.uid) {
    throw new HttpError("permission-denied", "You cannot modify your own role.");
  }

  const { isValidRole } = require("./authz");
  if (!isValidRole(role)) {
    throw new HttpError(
      "invalid-argument",
      "Invalid role. Allowed values: TEACHER, STUDENT.",
    );
  }

  if (role === "PRINCIPAL") {
    throw new HttpError(
      "permission-denied",
      "Assigning the PRINCIPAL role is not allowed via this endpoint. " +
        "Use the secure administrator bootstrap procedure (see README).",
    );
  }

  let targetAuthUser;
  try {
    targetAuthUser = await adminAuth.getUser(targetUid.trim());
  } catch (err) {
    if (err && err.code === "auth/user-not-found") {
      throw new HttpError("not-found", "Target user does not exist.");
    }
    throw new HttpError("internal", "Failed to look up the target user.");
  }

  const targetDoc = await adminDb.collection("users").doc(targetAuthUser.uid).get();
  if (!targetDoc.exists) {
    throw new HttpError("not-found", "Target user profile does not exist.");
  }

  const previousRole = (targetDoc.data() || {}).role || null;

  await adminAuth.setCustomUserClaims(targetAuthUser.uid, { role });
  await targetDoc.ref.update({
    role,
    updatedAt: new Date(),
  });

  await logAudit({
    actorUid: caller.uid,
    targetUid: targetAuthUser.uid,
    action: AuditAction.ROLE_ASSIGNED,
    details: {
      previousRole,
      newRole: role,
      changedBy: caller.uid,
    },
  });

  return {
    uid: targetAuthUser.uid,
    role,
    previousRole,
  };
}

async function enableDisableUser(ctx) {
  const caller = await ctx.requirePrincipal();
  const { userUid, status, enable } = ctx.data || {};

  if (!userUid || typeof userUid !== "string" || userUid.trim().length === 0) {
    throw new HttpError("invalid-argument", "User UID is required.");
  }
  const targetUid = userUid.trim();

  if (targetUid === caller.uid) {
    throw new HttpError(
      "permission-denied",
      "You cannot change your own account status.",
    );
  }

  let newStatus;
  if (status !== undefined) {
    if (!isValidStatus(status)) {
      throw invalidStatusError();
    }
    newStatus = status;
  } else if (enable === true) {
    newStatus = "ACTIVE";
  } else if (enable === false) {
    newStatus = "INACTIVE";
  } else {
    throw new HttpError("invalid-argument", "Provide a status or an enable flag.");
  }

  const result = await applyAccountStatus(targetUid, newStatus);

  await logAudit({
    actorUid: caller.uid,
    targetUid,
    action: AuditAction.ACCOUNT_STATUS_CHANGED,
    details: {
      userUid: targetUid,
      role: result.role,
      newStatus,
      changedBy: caller.uid,
    },
  });

  return {
    uid: targetUid,
    status: newStatus,
    notice:
      newStatus === "ACTIVE"
        ? "Account enabled successfully."
        : `Account ${newStatus === "SUSPENDED" ? "suspended" : "disabled"} successfully.`,
  };
}

// ---------------------------------------------------------------------------
// Soft deletes (FIX: users/{uid}.status mirrored to INACTIVE in same batch)
// ---------------------------------------------------------------------------

async function softDeleteStudent(ctx) {
  const caller = await ctx.requirePrincipal();
  const { studentUid } = ctx.data || {};

  if (!studentUid || typeof studentUid !== "string" || studentUid.trim().length === 0) {
    throw new HttpError("invalid-argument", "Student UID is required.");
  }
  const trimmedUid = studentUid.trim();

  const studentRef = adminDb.collection("students").doc(trimmedUid);
  const studentDoc = await studentRef.get();
  if (!studentDoc.exists) {
    throw new HttpError("not-found", "Student not found.");
  }

  const now = new Date();
  const userRef = adminDb.collection("users").doc(trimmedUid);
  const userDoc = await userRef.get();

  const batch = adminDb.batch();
  batch.update(studentRef, { status: "INACTIVE", updatedAt: now });
  if (userDoc.exists) {
    batch.update(userRef, { status: "INACTIVE", updatedAt: now });
  }
  await batch.commit();

  try {
    await adminAuth.updateUser(trimmedUid, { disabled: true });
  } catch {
    // Best-effort; continue even if Auth update fails
  }

  await logAudit({
    actorUid: caller.uid,
    targetUid: trimmedUid,
    action: AuditAction.USER_STATUS_CHANGED,
    details: {
      studentUid: trimmedUid,
      previousStatus: "ACTIVE",
      newStatus: "INACTIVE",
      disabledAuthAccount: true,
      deletedBy: caller.uid,
    },
  });

  return {
    uid: trimmedUid,
    status: "INACTIVE",
    notice: "Student soft-deleted successfully. Account disabled.",
  };
}

// ---------------------------------------------------------------------------
// Hard delete (FIX: completely removes student + auth + attendance records)
// ---------------------------------------------------------------------------

async function deleteStudent(ctx) {
  const caller = await ctx.requirePrincipal();
  const { studentUid } = ctx.data || {};

  if (!studentUid || typeof studentUid !== "string" || studentUid.trim().length === 0) {
    throw new HttpError("invalid-argument", "Student UID is required.");
  }
  const trimmedUid = studentUid.trim();

  const studentRef = adminDb.collection("students").doc(trimmedUid);
  const studentDoc = await studentRef.get();
  if (!studentDoc.exists) {
    throw new HttpError("not-found", "Student not found.");
  }

  // Delete every document keyed to this student (Firestore batches are
  // capped at 500 writes, so commit in chunks).
  const deleteByStudentUid = async (collection) => {
    const snapshot = await adminDb
      .collection(collection)
      .where("studentUid", "==", trimmedUid)
      .get();
    for (let i = 0; i < snapshot.docs.length; i += 450) {
      const batch = adminDb.batch();
      snapshot.docs.slice(i, i + 450).forEach((doc) => batch.delete(doc.ref));
      await batch.commit();
    }
  };

  await deleteByStudentUid("attendance_records");
  await deleteByStudentUid("device_registrations");
  await deleteByStudentUid("device_sessions");

  // Delete student document
  await studentRef.delete();

  // Delete user document
  const userRef = adminDb.collection("users").doc(trimmedUid);
  await userRef.delete();

  // Delete the authentication account
  try {
    await adminAuth.deleteUser(trimmedUid);
  } catch (err) {
    // If the auth account was already deleted, continue
    if (err.code !== "auth/user-not-found") {
      throw err;
    }
  }

  await logAudit({
    actorUid: caller.uid,
    targetUid: trimmedUid,
    action: AuditAction.USER_DELETED,
    details: {
      studentUid: trimmedUid,
      deletedBy: caller.uid,
    },
  });

  return {
    uid: trimmedUid,
    notice: "Student permanently deleted. All associated data removed.",
  };
}

async function softDeleteTeacher(ctx) {
  const caller = await ctx.requirePrincipal();
  const { teacherUid } = ctx.data || {};

  if (!teacherUid || typeof teacherUid !== "string" || teacherUid.trim().length === 0) {
    throw new HttpError("invalid-argument", "Teacher UID is required.");
  }
  const trimmedUid = teacherUid.trim();

  const teacherRef = adminDb.collection("teachers").doc(trimmedUid);
  const teacherDoc = await teacherRef.get();
  if (!teacherDoc.exists) {
    throw new HttpError("not-found", "Teacher not found.");
  }

  const now = new Date();
  const userRef = adminDb.collection("users").doc(trimmedUid);
  const userDoc = await userRef.get();

  const batch = adminDb.batch();
  batch.update(teacherRef, { status: "INACTIVE", updatedAt: now });
  if (userDoc.exists) {
    batch.update(userRef, { status: "INACTIVE", updatedAt: now });
  }
  await batch.commit();

  try {
    await adminAuth.updateUser(trimmedUid, { disabled: true });
  } catch {
    // Best-effort; continue even if Auth update fails
  }

  await logAudit({
    actorUid: caller.uid,
    targetUid: trimmedUid,
    action: AuditAction.USER_STATUS_CHANGED,
    details: {
      teacherUid: trimmedUid,
      previousStatus: "ACTIVE",
      newStatus: "INACTIVE",
      disabledAuthAccount: true,
      deletedBy: caller.uid,
    },
  });

  return {
    uid: trimmedUid,
    status: "INACTIVE",
    notice: "Teacher soft-deleted successfully. Account disabled.",
  };
}

// ---------------------------------------------------------------------------
// Reads: getStudent / listStudents / listTeachers
// ---------------------------------------------------------------------------

async function getStudent(ctx) {
  const caller = await ctx.requireCaller();
  if (!caller) {
    throw new HttpError("permission-denied", "Authentication required.");
  }

  const studentUid = ctx.data ? ctx.data.studentUid : undefined;
  if (!studentUid || typeof studentUid !== "string" || studentUid.trim().length === 0) {
    throw new HttpError("invalid-argument", "Student UID is required.");
  }

  const studentRef = adminDb.collection("students").doc(studentUid.trim());
  const studentDoc = await studentRef.get();
  if (!studentDoc.exists) {
    throw new HttpError("not-found", "Student not found.");
  }

  const data = studentDoc.data() || {};
  const ownerUid = data.uid || studentDoc.id;

  if (caller.role === "STUDENT") {
    if (ownerUid !== caller.uid) {
      throw new HttpError(
        "permission-denied",
        "Students may read only their own records.",
      );
    }
  } else if (caller.role === "TEACHER") {
    const snapshot = await adminDb
      .collection("teacher_assignments")
      .where("teacherUid", "==", caller.uid)
      .get();

    const hasScope = snapshot.docs.some((docSnap) => {
      const assignment = docSnap.data() || {};
      return assignment.tradeId === data.tradeId || assignment.batchId === data.batchId;
    });

    if (!hasScope) {
      throw new HttpError(
        "permission-denied",
        "Teacher is not assigned to this student's trade or batch.",
      );
    }
  }

  return normalizeFirestoreValue({ ...data, uid: ownerUid });
}

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 500;

function normalizeFilter(value) {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function validateStatusFilter(status) {
  if (status === undefined || status === null || status === "") {
    return undefined;
  }
  if (!isValidStatus(status)) {
    throw invalidStatusError();
  }
  return status;
}

function studentToRecord(id, data) {
  const d = data || {};
  return {
    uid: id,
    name: d.name || "",
    email: d.email || "",
    rollNumber: d.rollNumber || "",
    tradeId: d.tradeId || "",
    batchId: d.batchId || "",
    status: d.status || "",
    deviceUserId: d.deviceUserId || null,
  };
}

function compareStudents(a, b) {
  return a.rollNumber.localeCompare(b.rollNumber, undefined, { numeric: true });
}

async function listStudents(ctx) {
  const caller = await ctx.requireAnyAuthenticated();
  const data = ctx.data || {};

  const tradeId = normalizeFilter(data.tradeId);
  const batchId = normalizeFilter(data.batchId);
  const status = validateStatusFilter(data.status);

  const requestedPage = Number(data.page);
  const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const requestedPageSize = Number(data.pageSize);
  const pageSize =
    Number.isInteger(requestedPageSize) && requestedPageSize > 0
      ? Math.min(requestedPageSize, MAX_PAGE_SIZE)
      : DEFAULT_PAGE_SIZE;

  let records = [];

  if (caller.role === "PRINCIPAL") {
    let query = adminDb.collection("students");
    if (tradeId) {
      query = query.where("tradeId", "==", tradeId);
    }
    if (batchId) {
      query = query.where("batchId", "==", batchId);
    }
    if (status) {
      query = query.where("status", "==", status);
    }
    const snapshot = await query.get();
    records = snapshot.docs.map((doc) => studentToRecord(doc.id, doc.data()));
  } else if (caller.role === "TEACHER") {
    const scope = await getTeacherScope(caller.uid);

    if (!hasTeacherScope(scope)) {
      return { students: [], total: 0, page, pageSize, hasMore: false };
    }

    if (tradeId && !scope.tradeIds.includes(tradeId)) {
      return { students: [], total: 0, page, pageSize, hasMore: false };
    }
    if (batchId && !scope.batchIds.includes(batchId)) {
      return { students: [], total: 0, page, pageSize, hasMore: false };
    }

    const scoped = await listStudentsInScope(scope);
    records = scoped
      .filter((student) => matchesTeacherScope(student.data, scope))
      .map((student) => studentToRecord(student.id, student.data));

    if (tradeId) {
      records = records.filter((student) => student.tradeId === tradeId);
    }
    if (batchId) {
      records = records.filter((student) => student.batchId === batchId);
    }
  } else {
    const doc = await adminDb.collection("students").doc(caller.uid).get();
    if (doc.exists) {
      records = [studentToRecord(doc.id, doc.data() || {})];
    }
  }

  if (status) {
    records = records.filter((student) => student.status === status);
  }

  records.sort(compareStudents);

  const total = records.length;
  const start = (page - 1) * pageSize;
  const studentsPage = records.slice(start, start + pageSize);

  return {
    students: studentsPage,
    total,
    page,
    pageSize,
    hasMore: start + studentsPage.length < total,
  };
}

function teacherToRecord(id, data) {
  const d = data || {};
  return {
    uid: id,
    name: d.name || "",
    email: d.email || "",
    tradeId: d.tradeId || "",
    batchId: d.batchId || "",
    status: d.status || "",
  };
}

async function listTeachers(ctx) {
  const caller = await ctx.requireAnyAuthenticated();
  const status = ctx.data ? ctx.data.status : undefined;

  if (status !== undefined && status !== null && status !== "" && !isValidStatus(status)) {
    throw invalidStatusError();
  }

  let teachers;

  if (caller.role === "PRINCIPAL") {
    let query = adminDb.collection("teachers");
    if (status) {
      query = query.where("status", "==", status);
    }
    const snapshot = await query.get();
    teachers = snapshot.docs.map((doc) => teacherToRecord(doc.id, doc.data()));
  } else if (caller.role === "TEACHER") {
    const doc = await adminDb.collection("teachers").doc(caller.uid).get();
    teachers = doc.exists ? [teacherToRecord(doc.id, doc.data() || {})] : [];
  } else {
    throw new HttpError("permission-denied", "Students cannot list teachers.");
  }

  if (status) {
    teachers = teachers.filter((teacher) => teacher.status === status);
  }

  return { teachers };
}

// ---------------------------------------------------------------------------
// Attendance: processAttendance (FIXED)
// ---------------------------------------------------------------------------

const ATTENDANCE_STATUSES = ["PRESENT", "ABSENT", "LATE"];

function validateAttendanceInput(input) {
  const errors = [];
  const record = input && typeof input === "object" ? input : {};

  if (!record.studentUid || typeof record.studentUid !== "string" || !UID_REGEX.test(record.studentUid)) {
    errors.push({ field: "studentUid", message: "A valid student UID is required." });
  }

  if (!record.date || typeof record.date !== "string" || !isValidDateString(record.date)) {
    errors.push({ field: "date", message: "Date must be a valid YYYY-MM-DD date." });
  }

  // FIX: subjectId is optional (empty/missing canonicalizes to GENERAL, which
  // is also the deterministic-document-ID component). The original required it.
  let subjectId = "";
  if (record.subjectId !== undefined && record.subjectId !== null && record.subjectId !== "") {
    if (typeof record.subjectId !== "string") {
      errors.push({ field: "subjectId", message: "Subject ID is required." });
    } else {
      subjectId = record.subjectId.trim();
    }
  }
  if (!subjectId) {
    subjectId = "GENERAL";
  }

  if (!record.status || !ATTENDANCE_STATUSES.includes(record.status)) {
    errors.push({
      field: "status",
      message: `Status must be one of: ${ATTENDANCE_STATUSES.join(", ")}.`,
    });
  }

  // FIX: client-supplied markedBy is ignored entirely (never trusted, never
  // required). The handler always stamps markedBy = caller.uid.

  if (
    record.notes !== undefined &&
    record.notes !== null &&
    typeof record.notes !== "string"
  ) {
    errors.push({ field: "notes", message: "Notes must be a string." });
  }

  if (errors.length > 0) {
    const message = errors.map((e) => `${e.field}: ${e.message}`).join("; ");
    throw new Error(`Invalid attendance record: ${message}`);
  }

  return {
    studentUid: record.studentUid,
    date: record.date,
    subjectId,
    status: record.status,
    classGroupId: record.classGroupId ? String(record.classGroupId) : undefined,
    notes: record.notes ? String(record.notes) : undefined,
  };
}

async function processAttendance(ctx) {
  const caller = await ctx.requireTeacherOrAbove();

  if (!hasPermission(caller.role, "attendance:create")) {
    throw new HttpError("permission-denied", "You are not allowed to mark attendance.");
  }

  const records = ctx.data ? ctx.data.records : undefined;
  if (!Array.isArray(records) || records.length === 0) {
    throw new HttpError("invalid-argument", "At least one attendance record is required.");
  }
  if (records.length > 500) {
    throw new HttpError("invalid-argument", "Maximum 500 records per request.");
  }

  const validated = [];
  for (const record of records) {
    try {
      validated.push(validateAttendanceInput(record));
    } catch (err) {
      throw new HttpError(
        "invalid-argument",
        err instanceof Error ? err.message : "Invalid attendance record.",
      );
    }
  }

  // FIX: a TEACHER may only mark students inside their assignment scope.
  if (caller.role === "TEACHER") {
    const scope = await getTeacherScope(caller.uid);
    const outOfScope = [];
    for (const record of validated) {
      const studentDoc = await adminDb.collection("students").doc(record.studentUid).get();
      if (!studentDoc.exists) {
        outOfScope.push(record.studentUid);
        continue;
      }
      const studentData = studentDoc.data() || {};
      if (!matchesTeacherScope(studentData, scope)) {
        outOfScope.push(studentData.rollNumber ? String(studentData.rollNumber) : record.studentUid);
      }
    }
    if (outOfScope.length > 0) {
      throw new HttpError(
        "permission-denied",
        `Teacher is not assigned to one or more of the students: ${outOfScope.join(", ")}.`,
      );
    }
  }

  const batch = adminDb.batch();
  const processed = [];
  const skipped = [];
  const pendingWrites = [];
  const seenDocIds = new Set();

  for (const record of validated) {
    const duplicate = await hasDuplicateAttendance({
      studentUid: record.studentUid,
      date: record.date,
      subjectId: record.subjectId,
    });

    const docId = attendanceDocId(record.studentUid, record.date, record.subjectId);

    if (duplicate || seenDocIds.has(docId)) {
      skipped.push({
        studentUid: record.studentUid,
        date: record.date,
        subjectId: record.subjectId,
        reason: "Attendance record already exists for this student, date and subject.",
      });
      continue;
    }
    seenDocIds.add(docId);

    const docRef = adminDb.collection("attendance_records").doc(docId);
    const docData = {
      studentUid: record.studentUid,
      date: record.date,
      subjectId: record.subjectId,
      status: record.status,
      // FIX: always the authenticated caller, never client-supplied.
      markedBy: caller.uid,
      classGroupId: record.classGroupId || null,
      notes: record.notes || null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    batch.create(docRef, docData);

    const processedEntry = {
      studentUid: record.studentUid,
      date: record.date,
      subjectId: record.subjectId,
      status: record.status,
      recordId: docRef.id,
      duplicate: false,
    };
    processed.push(processedEntry);
    pendingWrites.push({ processedEntry, docData });
  }

  if (pendingWrites.length > 0) {
    try {
      await batch.commit();
    } catch (err) {
      if (!isAlreadyExistsError(err)) {
        throw err;
      }
      // A deterministic create lost a race against a record the pre-query did
      // not match (e.g. a legacy RFID doc). Replay individually so only the
      // colliding record degrades to "skipped" instead of failing the batch.
      const succeeded = [];
      for (const pending of pendingWrites) {
        try {
          await adminDb
            .collection("attendance_records")
            .doc(pending.processedEntry.recordId)
            .create(pending.docData);
          succeeded.push(pending.processedEntry);
        } catch (createErr) {
          if (isAlreadyExistsError(createErr)) {
            skipped.push({
              studentUid: pending.processedEntry.studentUid,
              date: pending.processedEntry.date,
              subjectId: pending.processedEntry.subjectId,
              reason:
                "Attendance record already exists for this student, date and subject.",
            });
          } else {
            throw createErr;
          }
        }
      }
      processed.length = 0;
      processed.push(...succeeded);
    }
  }

  const today = new Date().toISOString().slice(0, 10);

  await logAudit({
    actorUid: caller.uid,
    action: AuditAction.ATTENDANCE_PROCESSED,
    details: {
      processedCount: processed.length,
      skippedCount: skipped.length,
      date: today,
      markedBy: caller.uid,
    },
  });

  return { processed, skipped };
}

// ---------------------------------------------------------------------------
// Attendance permission request (FIXED: forced teacherUid + assignment scope)
// ---------------------------------------------------------------------------

async function attendancePermissionRequest(ctx) {
  const caller = await ctx.requireTeacherOrAbove();
  const {
    tradeId,
    batchId,
    studentUids,
    date,
    subjectId,
    validFrom,
    validUntil,
    reason,
  } = ctx.data || {};

  // FIX: teacherUid is always the caller; any body value is ignored.
  const teacherUid = caller.uid;

  if (!tradeId && !batchId) {
    throw new HttpError(
      "invalid-argument",
      "Either tradeId or batchId must be specified.",
    );
  }

  if (!studentUids || !Array.isArray(studentUids) || studentUids.length === 0) {
    throw new HttpError("invalid-argument", "At least one student UID is required.");
  }

  if (!date || typeof date !== "string" || date.trim().length === 0) {
    throw new HttpError("invalid-argument", "Date is required.");
  }

  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  if (!dateRegex.test(date.trim())) {
    throw new HttpError("invalid-argument", "Date must be a valid YYYY-MM-DD date.");
  }
  const trimmedDate = date.trim();

  if (!validFrom || typeof validFrom !== "string" || !dateRegex.test(validFrom)) {
    throw new HttpError(
      "invalid-argument",
      "validFrom must be a valid YYYY-MM-DD date.",
    );
  }

  if (!validUntil || typeof validUntil !== "string" || !dateRegex.test(validUntil)) {
    throw new HttpError(
      "invalid-argument",
      "validUntil must be a valid YYYY-MM-DD date.",
    );
  }

  const teacherDoc = await adminDb.collection("teachers").doc(teacherUid).get();
  if (!teacherDoc.exists) {
    throw new HttpError("not-found", "Teacher record not found.");
  }

  // FIX: scope is checked against teacher_assignments (the original read the
  // mutable teachers/{uid}.tradeId/batchId profile fields, with a branch that
  // let a batch-only request pass on the trade check alone).
  const scope = await getTeacherScope(teacherUid);
  const requestedTrade = tradeId ? trimString(tradeId).toUpperCase() : "";
  const requestedBatch = batchId ? trimString(batchId) : "";
  const hasTradeScope =
    requestedTrade.length > 0 &&
    scope.tradeIds.some((t) => trimString(t).toUpperCase() === requestedTrade);
  const hasBatchScope =
    requestedBatch.length > 0 && scope.batchIds.includes(requestedBatch);

  if (!hasTradeScope && !hasBatchScope) {
    throw new HttpError(
      "permission-denied",
      "Teacher is not assigned to the specified trade or batch.",
    );
  }

  if (validFrom > validUntil) {
    throw new HttpError(
      "invalid-argument",
      "validFrom must be before or equal to validUntil.",
    );
  }

  const duplicateCheck = await adminDb
    .collection("attendance_permission_requests")
    .where("teacherUid", "==", teacherUid)
    .where("date", "==", trimmedDate)
    .where("status", "==", "PENDING")
    .get();

  if (!duplicateCheck.empty) {
    throw new HttpError(
      "already-exists",
      "A pending attendance permission request already exists for this teacher and date.",
    );
  }

  const requestId = `req-att-perm-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 9)}`;
  const now = new Date();

  try {
    // FIX: doc ref first, then set with the generated requestId stored on the
    // document (the original used add() and never persisted its requestId).
    // Submission only: no approval workflow is implemented (see README).
    const requestRef = adminDb.collection("attendance_permission_requests").doc(requestId);
    await requestRef.set({
      requestId,
      teacherUid,
      tradeId: tradeId ? trimString(tradeId).toUpperCase() : "",
      batchId: batchId ? trimString(batchId) : "",
      studentUids: studentUids.map((uid) => trimString(uid)),
      date: trimmedDate,
      subjectId: subjectId ? trimString(subjectId) : "",
      validFrom: trimString(validFrom),
      validUntil: trimString(validUntil),
      reason: reason || "",
      status: "PENDING",
      createdAt: now,
      createdBy: caller.uid,
    });

    await logAudit({
      actorUid: caller.uid,
      targetUid: `${teacherUid}-${trimmedDate}`,
      action: AuditAction.REQUEST_SUBMITTED,
      details: {
        requestId,
        teacherUid,
        date: trimmedDate,
        tradeId: tradeId || "",
        batchId: batchId || "",
        studentCount: studentUids.length,
        requestedBy: caller.uid,
      },
    });

    return {
      requestId,
      notice:
        "Attendance permission request submitted. Awaiting principal approval.",
    };
  } catch (err) {
    if (err instanceof HttpError) {
      throw err;
    }
    throw new HttpError("internal", "Failed to create attendance permission request.");
  }
}

// ---------------------------------------------------------------------------
// Student addition request (FIXED: submission only, no provisioning)
// ---------------------------------------------------------------------------

async function studentAdditionRequest(ctx) {
  const caller = await ctx.requireTeacherOrAbove();
  const {
    studentName,
    studentRollNumber,
    tradeId,
    batchId,
    email,
    deviceUserId,
    validFrom,
    validUntil,
    username,
    phone,
    address,
    dateOfBirth,
    admissionDate,
    parentGuardianName,
    parentGuardianPhone,
  } = ctx.data || {};

  // FIX: a TEACHER always submits as themselves; a PRINCIPAL may specify the
  // teacher on whose behalf the request is submitted.
  let effectiveTeacherUid;
  if (caller.role === "TEACHER") {
    effectiveTeacherUid = caller.uid;
  } else {
    const specified = ctx.data ? ctx.data.teacherUid : undefined;
    if (!specified || typeof specified !== "string" || specified.trim().length === 0) {
      throw new HttpError("invalid-argument", "Teacher UID is required.");
    }
    effectiveTeacherUid = specified.trim();
  }

  if (
    !studentName ||
    typeof studentName !== "string" ||
    studentName.trim().length === 0
  ) {
    throw new HttpError("invalid-argument", "Student name is required.");
  }

  if (
    !studentRollNumber ||
    typeof studentRollNumber !== "string" ||
    studentRollNumber.trim().length === 0
  ) {
    throw new HttpError("invalid-argument", "Roll number is required.");
  }

  const normalizedRollNumber = studentRollNumber.trim().toUpperCase();

  if (email && typeof email !== "string") {
    throw new HttpError("invalid-argument", "Email must be a string.");
  }

  if (deviceUserId && typeof deviceUserId !== "string") {
    throw new HttpError("invalid-argument", "Device user ID must be a string.");
  }

  // FIX: scope is verified for teacher callers against teacher_assignments.
  if (caller.role === "TEACHER") {
    const scope = await getTeacherScope(caller.uid);
    const requestedTrade = tradeId ? trimString(tradeId).toUpperCase() : "";
    const requestedBatch = batchId ? trimString(batchId) : "";
    const hasTradeScope =
      requestedTrade.length > 0 &&
      scope.tradeIds.some((t) => trimString(t).toUpperCase() === requestedTrade);
    const hasBatchScope =
      requestedBatch.length > 0 && scope.batchIds.includes(requestedBatch);

    if (!hasTradeScope && !hasBatchScope) {
      throw new HttpError(
        "permission-denied",
        "Teacher is not assigned to the specified trade or batch.",
      );
    }
  }

  const duplicateCheck = await adminDb
    .collection("student_addition_requests")
    .where("teacherUid", "==", effectiveTeacherUid)
    .where("studentRollNumber", "==", normalizedRollNumber)
    .where("status", "==", "PENDING")
    .get();

  if (!duplicateCheck.empty) {
    throw new HttpError(
      "already-exists",
      "A pending request for this student already exists from this teacher.",
    );
  }

  const normalizedUsername = username ? normalizeUsername(username) : "";
  if (normalizedUsername) validateUsernameFormat(normalizedUsername);
  const additionOptionals = optionalProfileFields(ctx.data || {}, {
    dateOfBirth: "Date of birth",
    admissionDate: "Admission date",
  });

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

  try {
    // FIX: write a PENDING request document only. The original immediately
    // provisioned a Firebase Auth account and wrote no request document,
    // despite the "awaiting principal approval" response. Approval (which
    // would call provisionStudent) is NOT implemented; see README.
    const requestRef = adminDb.collection("student_addition_requests").doc(requestId);
    await requestRef.set({
      requestId,
      teacherUid: effectiveTeacherUid,
      studentName: studentName.trim(),
      studentRollNumber: normalizedRollNumber,
      tradeId: tradeId ? trimString(tradeId) : "",
      batchId: batchId ? trimString(batchId) : "",
      email: normalizedEmail,
      username: normalizedUsername || "",
      deviceUserId: deviceUserId || null,
      ...additionOptionals,
      validFrom: typeof validFrom === "string" ? validFrom.trim() : "",
      validUntil: typeof validUntil === "string" ? validUntil.trim() : "",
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
        tradeId: tradeId || "",
        batchId: batchId || "",
        requestedBy: caller.uid,
      },
    });

    return {
      requestId,
      notice:
        "Student addition request submitted. Awaiting principal approval.",
    };
  } catch (err) {
    if (err instanceof HttpError) {
      throw err;
    }
    throw new HttpError("internal", "Failed to create student addition request.");
  }
}

// ---------------------------------------------------------------------------
// Username resolution (public, anti-enumeration) and student-addition approval
// ---------------------------------------------------------------------------

async function resolveUsername(ctx) {
  const generic = () => {
    throw new HttpError("unauthenticated", "Invalid username or password.");
  };
  const raw = normalizeUsername(
    (ctx.data && (ctx.data.username ?? ctx.data.identifier)) || "",
  );
  if (!raw) generic();
  if (raw.includes("@")) {
    if (!EMAIL_REGEX.test(raw)) generic();
    return { email: raw };
  }
  if (!USERNAME_REGEX.test(raw)) generic();
  const snap = await adminDb.collection("users").where("username", "==", raw).limit(1).get();
  if (snap.empty) generic();
  const email = snap.docs[0].data()?.email;
  if (!email || typeof email !== "string" || email.trim() === "") generic();
  return { email: email.trim().toLowerCase() };
}

async function listStudentAdditionRequests(ctx) {
  const caller = await ctx.requireAnyAuthenticated();
  if (caller.role === "STUDENT") {
    throw new HttpError("permission-denied", "Students cannot list student addition requests.");
  }
  const statusFilter =
    ctx.data && typeof ctx.data.status === "string" ? ctx.data.status.trim().toUpperCase() : "";
  if (statusFilter && !["PENDING", "APPROVED", "REJECTED"].includes(statusFilter)) {
    throw new HttpError("invalid-argument", "Invalid status. Allowed values: PENDING, APPROVED, REJECTED.");
  }
  let query = adminDb.collection("student_addition_requests");
  if (caller.role === "TEACHER") query = query.where("teacherUid", "==", caller.uid);
  if (statusFilter) query = query.where("status", "==", statusFilter);
  const snap = await query.limit(200).get();
  const requests = snap.docs.map((docSnap) => {
    const x = docSnap.data() || {};
    return {
      requestId: x.requestId || docSnap.id,
      teacherUid: x.teacherUid || "",
      studentName: x.studentName || "",
      studentRollNumber: x.studentRollNumber || "",
      tradeId: x.tradeId || "",
      batchId: x.batchId || "",
      email: x.email || "",
      username: x.username || "",
      deviceUserId: x.deviceUserId || null,
      status: x.status || "PENDING",
      provisionedUid: x.provisionedUid || null,
      decidedBy: x.decidedBy || null,
      createdAt: x.createdAt && x.createdAt.toDate ? x.createdAt.toDate().toISOString() : null,
    };
  });
  requests.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return { requests };
}

async function approveStudentAdditionRequest(ctx) {
  const caller = await ctx.requirePrincipal();
  const requestId = trimString(ctx.data && ctx.data.requestId);
  if (!requestId) throw new HttpError("invalid-argument", "Request ID is required.");
  const ref = adminDb.collection("student_addition_requests").doc(requestId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpError("not-found", "Student addition request not found.");
  const req = snap.data() || {};
  if (req.status !== "PENDING") {
    throw new HttpError("failed-precondition", "Request is not pending.");
  }
  const created = await provisionStudent(
    caller,
    {
      name: req.studentName,
      rollNumber: req.studentRollNumber,
      tradeId: req.tradeId,
      batchId: req.batchId,
      deviceUserId: req.deviceUserId || undefined,
      username: req.username || undefined,
      phone: req.phone || undefined,
      address: req.address || undefined,
      dateOfBirth: req.dateOfBirth || undefined,
      admissionDate: req.admissionDate || undefined,
      parentGuardianName: req.parentGuardianName || undefined,
      parentGuardianPhone: req.parentGuardianPhone || undefined,
    },
    { checkTradeBatchExists: true },
  );
  const now = new Date();
  await ref.update({
    status: "APPROVED",
    provisionedUid: created.uid,
    decidedBy: caller.uid,
    decidedAt: now,
    updatedAt: now,
  });
  await logAudit({
    actorUid: caller.uid,
    targetUid: created.uid,
    action: AuditAction.REQUEST_APPROVED,
    details: { requestId, rollNumber: created.rollNumber, email: created.email },
  });
  return {
    requestId,
    status: "APPROVED",
    uid: created.uid,
    email: created.email,
    username: created.username || null,
  };
}

async function rejectStudentAdditionRequest(ctx) {
  const caller = await ctx.requirePrincipal();
  const requestId = trimString(ctx.data && ctx.data.requestId);
  if (!requestId) throw new HttpError("invalid-argument", "Request ID is required.");
  const ref = adminDb.collection("student_addition_requests").doc(requestId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpError("not-found", "Student addition request not found.");
  const req = snap.data() || {};
  if (req.status !== "PENDING") {
    throw new HttpError("failed-precondition", "Request is not pending.");
  }
  const now = new Date();
  const remark = trimString(ctx.data && ctx.data.remark).slice(0, 500);
  await ref.update({
    status: "REJECTED",
    decidedBy: caller.uid,
    decidedAt: now,
    decisionRemark: remark || null,
    updatedAt: now,
  });
  await logAudit({
    actorUid: caller.uid,
    targetUid: requestId,
    action: AuditAction.REQUEST_REJECTED,
    details: { requestId, studentRollNumber: req.studentRollNumber || "" },
  });
  return { requestId, status: "REJECTED" };
}

// ---------------------------------------------------------------------------
// IoT devices (FIXED: hashed device sessions in Firestore)
// ---------------------------------------------------------------------------

const TOKEN_VALID_FOR_MINUTES = 60;

async function authenticateDevice(ctx) {
  const caller = await ctx.requirePrincipal();

  if (!hasPermission(caller.role, "iot:manage-devices")) {
    throw new HttpError(
      "permission-denied",
      "Insufficient permissions to manage devices.",
    );
  }

  const { deviceId, deviceKey } = ctx.data || {};

  if (!deviceId || typeof deviceId !== "string" || deviceId.trim().length === 0) {
    throw new HttpError("invalid-argument", "Device ID is required.");
  }
  if (!deviceKey || typeof deviceKey !== "string") {
    throw new HttpError("invalid-argument", "Device key is required.");
  }

  const trimmedDeviceId = deviceId.trim();

  const deviceDoc = await adminDb
    .collection("device_registrations")
    .doc(trimmedDeviceId)
    .get();
  if (!deviceDoc.exists) {
    throw new HttpError("not-found", "Device is not registered.");
  }

  const device = deviceDoc.data() || {};

  if (!device.isActive) {
    throw new HttpError("permission-denied", "Device is deactivated.");
  }

  // FIX: constant-time comparison. Stored deviceKeyHash may be a sha256 hex
  // digest (preferred) or a legacy plaintext key; hash the provided key and
  // compare when the stored value looks like a 64-char hex digest.
  const stored = device.deviceKeyHash;
  let keyValid = false;
  if (typeof stored === "string" && /^[0-9a-fA-F]{64}$/.test(stored)) {
    keyValid = safeEqualString(sha256Hex(deviceKey).toLowerCase(), stored.toLowerCase());
  } else if (typeof stored === "string") {
    keyValid = safeEqualString(deviceKey, stored);
  }

  if (!keyValid) {
    await logAudit({
      actorUid: caller.uid,
      targetUid: trimmedDeviceId,
      action: AuditAction.DEVICE_AUTHENTICATED,
      details: { result: "FAILED", reason: "Invalid device key" },
    });
    throw new HttpError("permission-denied", "Invalid device key.");
  }

  const expiresAt = new Date(Date.now() + TOKEN_VALID_FOR_MINUTES * 60 * 1000);
  const expiresAtISO = expiresAt.toISOString();
  const sessionToken = randomBytes(32).toString("hex");

  try {
    await adminDb
      .collection("device_sessions")
      .doc(sha256Hex(sessionToken))
      .set({
        deviceId: trimmedDeviceId,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expiresAt: expiresAtISO,
      });
  } catch {
    throw new HttpError("internal", "Failed to create device session.");
  }

  await logAudit({
    actorUid: caller.uid,
    targetUid: trimmedDeviceId,
    action: AuditAction.DEVICE_AUTHENTICATED,
    details: { result: "SUCCESS", expiresAt: expiresAtISO },
  });

  return {
    success: true,
    authenticated: true,
    deviceId: trimmedDeviceId,
    sessionToken,
    expiresAt: expiresAtISO,
  };
}

async function receiveRfidEvent(ctx) {
  const { deviceId, sessionToken, cardUid, timestamp } = ctx.data || {};

  if (!deviceId || typeof deviceId !== "string") {
    throw new HttpError("invalid-argument", "Device ID is required.");
  }
  if (!sessionToken || typeof sessionToken !== "string") {
    throw new HttpError("invalid-argument", "Session token is required.");
  }

  const trimmedDeviceId = deviceId.trim();

  // FIX: no Firebase auth and no in-memory token set. The session is verified
  // against device_sessions/{sha256(token)} (existence, expiry, device binding).
  const session = await getValidDeviceSession(trimmedDeviceId, sessionToken);
  if (!session) {
    throw new HttpError(
      "unauthenticated",
      "Invalid or expired device session token.",
    );
  }

  if (!cardUid || typeof cardUid !== "string" || cardUid.trim().length === 0) {
    throw new HttpError("invalid-argument", "Card UID is required.");
  }
  const trimmedCardUid = cardUid.trim();

  let eventDate;
  if (timestamp) {
    const parsed = new Date(timestamp);
    if (Number.isNaN(parsed.getTime())) {
      throw new HttpError("invalid-argument", "Timestamp must be a valid ISO 8601 date.");
    }
    eventDate = parsed.toISOString().slice(0, 10);
  } else {
    eventDate = new Date().toISOString().slice(0, 10);
  }

  const deviceDoc = await adminDb
    .collection("device_registrations")
    .doc(trimmedDeviceId)
    .get();
  if (!deviceDoc.exists || !(deviceDoc.data() || {}).isActive) {
    await logAudit({
      actorUid: `device:${trimmedDeviceId}`,
      action: AuditAction.RFID_EVENT_RECEIVED,
      details: { result: "DEVICE_INVALID", deviceId: trimmedDeviceId, cardUid: trimmedCardUid },
    });
    throw new HttpError("permission-denied", "Device is not registered or active.");
  }

  const studentsSnapshot = await adminDb
    .collection("users")
    .where("role", "==", "STUDENT")
    .where("cardId", "==", trimmedCardUid)
    .limit(1)
    .get();

  if (studentsSnapshot.empty) {
    await logAudit({
      actorUid: `device:${trimmedDeviceId}`,
      action: AuditAction.RFID_EVENT_RECEIVED,
      details: { result: "CARD_NOT_FOUND", deviceId: trimmedDeviceId, cardUid: trimmedCardUid },
    });
    return { accepted: false, duplicate: false };
  }

  const studentDoc = studentsSnapshot.docs[0];
  const student = studentDoc.data() || {};

  if (student.status !== "ACTIVE") {
    await logAudit({
      actorUid: `device:${trimmedDeviceId}`,
      targetUid: studentDoc.id,
      action: AuditAction.RFID_EVENT_RECEIVED,
      details: { result: "STUDENT_INACTIVE", deviceId: trimmedDeviceId, cardUid: trimmedCardUid },
    });
    return { accepted: false, duplicate: false };
  }

  const duplicate = await hasDuplicateAttendance({
    studentUid: studentDoc.id,
    date: eventDate,
  });

  if (duplicate) {
    await logAudit({
      actorUid: `device:${trimmedDeviceId}`,
      targetUid: studentDoc.id,
      action: AuditAction.RFID_EVENT_RECEIVED,
      details: { result: "DUPLICATE", deviceId: trimmedDeviceId, cardUid: trimmedCardUid, date: eventDate },
    });
    return { accepted: true, studentUid: studentDoc.id, name: student.name, duplicate: true };
  }

  // FIX: deterministic document ID with create() semantics. An already-exists
  // race is reported as the duplicate outcome instead of failing the scan.
  const docId = attendanceDocId(studentDoc.id, eventDate, null);
  const attendanceRef = adminDb.collection("attendance_records").doc(docId);
  try {
    await attendanceRef.create({
      studentUid: studentDoc.id,
      date: eventDate,
      subjectId: null,
      status: "PRESENT",
      markedBy: `device:${trimmedDeviceId}`,
      source: "RFID",
      deviceId: trimmedDeviceId,
      classGroupId: student.classGroupId || null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  } catch (err) {
    if (isAlreadyExistsError(err)) {
      await logAudit({
        actorUid: `device:${trimmedDeviceId}`,
        targetUid: studentDoc.id,
        action: AuditAction.RFID_EVENT_RECEIVED,
        details: { result: "DUPLICATE", deviceId: trimmedDeviceId, cardUid: trimmedCardUid, date: eventDate },
      });
      return { accepted: true, studentUid: studentDoc.id, name: student.name, duplicate: true };
    }
    throw err;
  }

  await logAudit({
    actorUid: `device:${trimmedDeviceId}`,
    targetUid: studentDoc.id,
    action: AuditAction.RFID_EVENT_RECEIVED,
    details: { result: "RECORDED", deviceId: trimmedDeviceId, cardUid: trimmedCardUid, date: eventDate },
  });

  return {
    accepted: true,
    studentUid: studentDoc.id,
    name: student.name,
    attendanceRecordId: attendanceRef.id,
    duplicate: false,
  };
}

// ---------------------------------------------------------------------------
// Machine attendance (FIXED: device session OR Firebase PRINCIPAL/TEACHER)
// ---------------------------------------------------------------------------

const MACHINE_STATUSES = ["PRESENT", "ABSENT", "LATE", "HALF_DAY"];

function validateMachineAttendanceInput(input) {
  const errors = [];
  const record = input && typeof input === "object" ? input : {};

  if (
    !record.studentUid ||
    typeof record.studentUid !== "string" ||
    !UID_REGEX.test(record.studentUid)
  ) {
    errors.push({ field: "studentUid", message: "A valid student UID is required." });
  }

  if (!record.date || typeof record.date !== "string" || !isValidDateString(record.date)) {
    errors.push({ field: "date", message: "Date must be a valid YYYY-MM-DD date." });
  }

  if (!record.status || !MACHINE_STATUSES.includes(String(record.status))) {
    errors.push({
      field: "status",
      message: "Status must be one of: PRESENT, ABSENT, LATE, HALF_DAY.",
    });
  }

  // FIX: the original validator rejected our own `device:{id}` marker with a
  // UID regex. markedBy is set by this server; only non-emptiness is checked.
  if (!record.markedBy || typeof record.markedBy !== "string" || record.markedBy.trim().length === 0) {
    errors.push({ field: "markedBy", message: "A valid marker UID is required." });
  }

  if (!record.source || String(record.source) !== "MACHINE") {
    errors.push({ field: "source", message: "Source must be one of: MACHINE, PRINCIPAL, TEACHER." });
  }

  if (
    record.source === "MACHINE" &&
    !record.checkInTime &&
    String(record.status) !== "ABSENT"
  ) {
    errors.push({
      field: "checkInTime",
      message: "Check-in time is required for MACHINE source records.",
    });
  }

  if (record.checkOutTime) {
    const checkOutOk =
      /^([01]\d|2[0-3]):([0-5]\d)(:([0-5]\d))?$/.test(String(record.checkOutTime)) ||
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/i.test(String(record.checkOutTime));
    if (!checkOutOk) {
      errors.push({
        field: "checkOutTime",
        message: "Check-out time must be in HH:MM format or ISO 8601 format.",
      });
    }
  }

  if (
    record.notes !== undefined &&
    record.notes !== null &&
    typeof record.notes !== "string"
  ) {
    errors.push({ field: "notes", message: "Notes must be a string." });
  }

  if (errors.length > 0) {
    const message = errors.map((e) => `${e.field}: ${e.message}`).join("; ");
    throw new Error(`Invalid machine attendance record: ${message}`);
  }

  return {
    studentUid: String(record.studentUid || ""),
    date: String(record.date || ""),
    subjectId:
      record.subjectId !== undefined && record.subjectId !== null && record.subjectId !== ""
        ? String(record.subjectId)
        : null,
    status: String(record.status || "PRESENT"),
    markedBy: String(record.markedBy || ""),
    checkInTime:
      record.checkInTime !== undefined && record.checkInTime !== null
        ? String(record.checkInTime)
        : null,
    checkOutTime:
      record.checkOutTime !== undefined && record.checkOutTime !== null
        ? String(record.checkOutTime)
        : null,
    source: "MACHINE",
    classGroupId:
      record.classGroupId !== undefined && record.classGroupId !== null
        ? String(record.classGroupId)
        : null,
    notes:
      record.notes !== undefined && record.notes !== null ? String(record.notes) : null,
  };
}

async function processMachineAttendance(ctx) {
  const data = ctx.data || {};
  const {
    deviceId,
    sessionToken,
    cardUid,
    subjectId,
    notes,
    timestamp,
    date: bodyDate,
    status: bodyStatus,
    checkInTime: bodyCheckInTime,
    checkOutTime: bodyCheckOutTime,
    classGroupId: bodyClassGroupId,
  } = data;

  const trimmedDeviceId = typeof deviceId === "string" ? deviceId.trim() : "";
  const trimmedCardForAudit = typeof cardUid === "string" ? cardUid.trim() : "";

  let actorUid = null;
  let markedBy = null;
  let deviceIdForAudit = trimmedDeviceId ? trimmedDeviceId : null;
  let authorized = false;

  const hasDeviceFields =
    typeof deviceId === "string" &&
    deviceId.trim().length > 0 &&
    typeof sessionToken === "string" &&
    sessionToken.trim().length > 0;

  // Mode (a): device session, verified exactly like receiveRfidEvent.
  if (hasDeviceFields) {
    const session = await getValidDeviceSession(trimmedDeviceId, sessionToken);
    if (session) {
      const deviceDoc = await adminDb
        .collection("device_registrations")
        .doc(trimmedDeviceId)
        .get();
      if (!deviceDoc.exists || !(deviceDoc.data() || {}).isActive) {
        await logAudit({
          actorUid: `device:${trimmedDeviceId}`,
          action: AuditAction.RFID_EVENT_RECEIVED,
          details: {
            result: "DEVICE_INVALID",
            deviceId: trimmedDeviceId,
            cardUid: trimmedCardForAudit,
          },
        });
        throw new HttpError("permission-denied", "Device is not registered or active.");
      }
      actorUid = `device:${trimmedDeviceId}`;
      markedBy = actorUid;
      authorized = true;
    }
  }

  // Mode (b): Firebase Bearer token of a PRINCIPAL or TEACHER. STUDENT
  // callers are rejected by requireTeacherOrAbove.
  if (!authorized && ctx.hasBearerToken) {
    const caller = await ctx.tryCaller();
    if (!caller) {
      throw new HttpError("unauthenticated", "Authentication required.");
    }
    requireTeacherOrAbove(caller);
    actorUid = caller.uid;
    markedBy = caller.uid;
    authorized = true;
  }

  if (!authorized) {
    if (hasDeviceFields) {
      throw new HttpError("unauthenticated", "Invalid or expired device session token.");
    }
    throw new HttpError("unauthenticated", "Authentication required.");
  }

  if (!cardUid || typeof cardUid !== "string" || cardUid.trim().length === 0) {
    throw new HttpError("invalid-argument", "Card UID is required.");
  }
  const trimmedCardUid = cardUid.trim();

  const studentsSnapshot = await adminDb
    .collection("users")
    .where("role", "==", "STUDENT")
    .where("cardId", "==", trimmedCardUid)
    .limit(1)
    .get();

  if (studentsSnapshot.empty) {
    await logAudit({
      actorUid,
      action: AuditAction.RFID_EVENT_RECEIVED,
      details: { result: "CARD_NOT_FOUND", deviceId: deviceIdForAudit, cardUid: trimmedCardUid },
    });
    return { accepted: false, duplicate: false, status: "CARD_NOT_FOUND" };
  }

  const studentDoc = studentsSnapshot.docs[0];
  const student = studentDoc.data() || {};
  const studentUid = studentDoc.id;

  if (student.status !== "ACTIVE") {
    await logAudit({
      actorUid,
      targetUid: studentUid,
      action: AuditAction.RFID_EVENT_RECEIVED,
      details: { result: "STUDENT_INACTIVE", deviceId: deviceIdForAudit, cardUid: trimmedCardUid },
    });
    return {
      accepted: false,
      duplicate: false,
      studentUid,
      name: student.name || "",
      status: "STUDENT_INACTIVE",
    };
  }

  let eventDate;
  if (typeof bodyDate === "string" && bodyDate.trim().length > 0) {
    eventDate = bodyDate.trim();
  } else if (timestamp) {
    const parsed = new Date(timestamp);
    eventDate = Number.isNaN(parsed.getTime())
      ? String(timestamp)
      : parsed.toISOString().slice(0, 10);
  } else {
    eventDate = new Date().toISOString().slice(0, 10);
  }

  const rawInput = {
    studentUid,
    date: eventDate,
    subjectId: subjectId || undefined,
    status: bodyStatus !== undefined && bodyStatus !== null ? bodyStatus : "PRESENT",
    markedBy,
    checkInTime: bodyCheckInTime !== undefined && bodyCheckInTime !== null ? bodyCheckInTime : "08:00:00",
    checkOutTime: bodyCheckOutTime !== undefined ? bodyCheckOutTime : null,
    source: "MACHINE",
    classGroupId:
      bodyClassGroupId !== undefined && bodyClassGroupId !== null
        ? bodyClassGroupId
        : student.classGroupId !== undefined && student.classGroupId !== null
          ? student.classGroupId
          : undefined,
    notes: notes || undefined,
  };

  let validated;
  try {
    validated = validateMachineAttendanceInput(rawInput);
  } catch (err) {
    await logAudit({
      actorUid,
      action: AuditAction.RFID_EVENT_RECEIVED,
      details: {
        result: "VALIDATION_ERROR",
        deviceId: deviceIdForAudit,
        cardUid: trimmedCardUid,
        error: String(err && err.message ? err.message : err),
      },
    });
    throw new HttpError(
      "invalid-argument",
      "Failed to validate machine attendance record.",
    );
  }

  const dupResult = await findDuplicateAttendance({
    studentUid: validated.studentUid,
    date: validated.date,
    subjectId: validated.subjectId || undefined,
  });

  if (dupResult) {
    await logAudit({
      actorUid,
      targetUid: validated.studentUid,
      action: AuditAction.RFID_EVENT_RECEIVED,
      details: {
        result: "DUPLICATE",
        deviceId: deviceIdForAudit,
        cardUid: trimmedCardUid,
        date: validated.date,
      },
    });
    return {
      accepted: true,
      studentUid: validated.studentUid,
      name: student.name || "",
      attendanceRecordId: dupResult.recordId,
      duplicate: true,
      status: dupResult.data.status || "PRESENT",
    };
  }

  const docId = attendanceDocId(validated.studentUid, validated.date, validated.subjectId);
  const attendanceRef = adminDb.collection("attendance_records").doc(docId);

  try {
    await attendanceRef.create({
      studentUid: validated.studentUid,
      date: validated.date,
      subjectId: validated.subjectId || null,
      status: validated.status,
      markedBy: validated.markedBy,
      classGroupId: validated.classGroupId,
      notes: validated.notes,
      source: "MACHINE",
      checkInTime: validated.checkInTime,
      checkOutTime: validated.checkOutTime,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  } catch (err) {
    if (isAlreadyExistsError(err)) {
      await logAudit({
        actorUid,
        targetUid: validated.studentUid,
        action: AuditAction.RFID_EVENT_RECEIVED,
        details: {
          result: "DUPLICATE",
          deviceId: deviceIdForAudit,
          cardUid: trimmedCardUid,
          date: validated.date,
        },
      });
      let existingStatus = validated.status;
      try {
        const existingDoc = await attendanceRef.get();
        if (existingDoc.exists) {
          existingStatus = (existingDoc.data() || {}).status || existingStatus;
        }
      } catch {
        // fall back to the validated status
      }
      return {
        accepted: true,
        studentUid: validated.studentUid,
        name: student.name || "",
        attendanceRecordId: attendanceRef.id,
        duplicate: true,
        status: existingStatus,
      };
    }
    throw err;
  }

  await logAudit({
    actorUid,
    targetUid: validated.studentUid,
    action: AuditAction.RFID_EVENT_RECEIVED,
    details: {
      result: "RECORDED",
      deviceId: deviceIdForAudit,
      cardUid: trimmedCardUid,
      studentUid: validated.studentUid,
      date: validated.date,
      status: validated.status,
      subjectId: validated.subjectId || null,
    },
  });

  return {
    accepted: true,
    studentUid: validated.studentUid,
    name: student.name || "",
    attendanceRecordId: attendanceRef.id,
    duplicate: false,
    status: validated.status,
  };
}

// ---------------------------------------------------------------------------
// Health check (no auth; never leaks the underlying Firestore error)
// ---------------------------------------------------------------------------

async function healthCheck() {
  let firestoreStatus = "reachable";
  let ok = true;
  try {
    await adminDb.collection("_health").limit(1).get();
  } catch {
    ok = false;
    firestoreStatus = "unreachable";
  }
  return {
    status: ok ? "ok" : "degraded",
    timestamp: new Date().toISOString(),
    checks: { firestore: firestoreStatus },
  };
}

// ---------------------------------------------------------------------------
// updateStudent / updateTeacher (ported from functions; principal-only,
// audited). Added to complete the frontend transport contract.
// ---------------------------------------------------------------------------

async function updateStudent(ctx) {
  const caller = await ctx.requirePrincipal();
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
  } = ctx.data;
  if (!isNonEmptyString(studentUid)) {
    throw new HttpError("invalid-argument", "Student UID is required.");
  }
  const uid = String(studentUid).trim();
  const studentRef = adminDb.collection("students").doc(uid);
  const studentDoc = await studentRef.get();
  if (!studentDoc.exists) {
    throw new HttpError("not-found", "Student not found.");
  }

  const updateData = { updatedAt: new Date() };
  if (tradeId !== undefined && isNonEmptyString(tradeId)) {
    const tradeCheck = await adminDb.collection("trades").doc(String(tradeId).trim().toUpperCase()).get();
    if (!tradeCheck.exists) throw new HttpError("not-found", "Trade not found.");
    updateData.tradeId = String(tradeId).trim();
  }
  if (batchId !== undefined && isNonEmptyString(batchId)) {
    const batchCheck = await adminDb.collection("batches").doc(String(batchId).trim()).get();
    if (!batchCheck.exists) throw new HttpError("not-found", "Batch not found.");
    updateData.batchId = String(batchId).trim();
  }
  if (rollNumber !== undefined && isNonEmptyString(rollNumber)) {
    const normalizedRollNumber = String(rollNumber).trim().toUpperCase();
    const rollSnapshot = await adminDb
      .collection("students")
      .where("rollNumber", "==", normalizedRollNumber)
      .get();
    if (!rollSnapshot.empty && rollSnapshot.docs[0].id !== uid) {
      throw new HttpError(
        "already-exists",
        `A student with roll number ${normalizedRollNumber} already exists.`,
      );
    }
    updateData.rollNumber = normalizedRollNumber;
  }
  if (status !== undefined) {
    if (!isValidStatus(status)) throw invalidStatusError();
    updateData.status = status;
  }
  if (deviceUserId !== undefined && typeof deviceUserId === "string") {
    updateData.deviceUserId = deviceUserId;
  }

  const usersSync = {};
  if (username !== undefined && username !== null && String(username).trim() !== "") {
    const normalizedUsername = normalizeUsername(username);
    validateUsernameFormat(normalizedUsername);
    await assertUsernameAvailable(normalizedUsername, uid);
    updateData.username = normalizedUsername;
    usersSync.username = normalizedUsername;
  }
  const studentOptionals = optionalProfileFields(ctx.data, {
    dateOfBirth: "Date of birth",
    admissionDate: "Admission date",
  });
  for (const [field, value] of Object.entries(studentOptionals)) {
    updateData[field] = value;
    if (field === "phone" || field === "address") usersSync[field] = value;
  }

  if (Object.keys(usersSync).length > 0) {
    const batch = adminDb.batch();
    batch.update(studentRef, updateData);
    batch.update(adminDb.collection("users").doc(uid), {
      ...usersSync,
      updatedAt: updateData.updatedAt,
    });
    await batch.commit();
  } else {
    await studentRef.update(updateData);
  }
  const updated = (await studentRef.get()).data() || {};
  await logAudit({
    actorUid: caller.uid,
    targetUid: uid,
    action: AuditAction.USER_STATUS_CHANGED,
    details: {
      studentUid: uid,
      updatedFields: Object.keys(ctx.data),
      tradeId: tradeId ?? studentDoc.data()?.tradeId,
      batchId: batchId ?? studentDoc.data()?.batchId,
      status,
      deviceUserId: deviceUserId ?? studentDoc.data()?.deviceUserId,
      updatedBy: caller.uid,
    },
  });

  return {
    uid,
    rollNumber: updated.rollNumber,
    tradeId: updated.tradeId ?? studentDoc.data()?.tradeId ?? "",
    batchId: updated.batchId ?? studentDoc.data()?.batchId ?? "",
    status: updated.status,
    notice: "Student updated successfully.",
  };
}

async function updateTeacher(ctx) {
  const caller = await ctx.requirePrincipal();
  const { teacherUid, tradeId, batchId, status, username, phone, address, joiningDate, designation } =
    ctx.data;
  if (!isNonEmptyString(teacherUid)) {
    throw new HttpError("invalid-argument", "Teacher UID is required.");
  }
  const uid = String(teacherUid).trim();
  const teacherRef = adminDb.collection("teachers").doc(uid);
  const teacherDoc = await teacherRef.get();
  if (!teacherDoc.exists) {
    throw new HttpError("not-found", "Teacher not found.");
  }

  const updateData = { updatedAt: new Date() };
  if (tradeId !== undefined && isNonEmptyString(tradeId)) {
    const tradeCheck = await adminDb.collection("trades").doc(String(tradeId).trim().toUpperCase()).get();
    if (!tradeCheck.exists) throw new HttpError("not-found", "Trade not found.");
    updateData.tradeId = String(tradeId).trim();
  }
  if (batchId !== undefined && isNonEmptyString(batchId)) {
    const batchCheck = await adminDb.collection("batches").doc(String(batchId).trim()).get();
    if (!batchCheck.exists) throw new HttpError("not-found", "Batch not found.");
    updateData.batchId = String(batchId).trim();
  }
  if (status !== undefined) {
    if (!isValidStatus(status)) throw invalidStatusError();
    updateData.status = status;
  }

  const usersSync = {};
  if (username !== undefined && username !== null && String(username).trim() !== "") {
    const normalizedUsername = normalizeUsername(username);
    validateUsernameFormat(normalizedUsername);
    await assertUsernameAvailable(normalizedUsername, uid);
    updateData.username = normalizedUsername;
    usersSync.username = normalizedUsername;
  }
  const teacherOptionals = optionalProfileFields(ctx.data, { joiningDate: "Joining date" });
  for (const [field, value] of Object.entries(teacherOptionals)) {
    updateData[field] = value;
    if (field === "phone" || field === "address") usersSync[field] = value;
  }

  if (Object.keys(usersSync).length > 0) {
    const batch = adminDb.batch();
    batch.update(teacherRef, updateData);
    batch.update(adminDb.collection("users").doc(uid), {
      ...usersSync,
      updatedAt: updateData.updatedAt,
    });
    await batch.commit();
  } else {
    await teacherRef.update(updateData);
  }
  const updated = (await teacherRef.get()).data() || {};
  await logAudit({
    actorUid: caller.uid,
    targetUid: uid,
    action: AuditAction.USER_STATUS_CHANGED,
    details: {
      teacherUid: uid,
      updatedFields: Object.keys(ctx.data),
      tradeId: tradeId ?? teacherDoc.data()?.tradeId,
      batchId: batchId ?? teacherDoc.data()?.batchId,
      status,
      updatedBy: caller.uid,
    },
  });

  return {
    uid,
    tradeId: updated.tradeId,
    batchId: updated.batchId,
    status: updated.status,
    notice: "Teacher updated successfully.",
  };
}

// Re-exported so server.js can resolve callers without importing authz twice.
module.exports = {
  handlers: null, // populated below
  provisionStudent,
  provisionTeacher,
  applyAccountStatus,
  healthCheck,
  createTrade,
  updateTrade,
  createBatch,
  updateBatch,
  createSubject,
  updateSubject,
  deactivateSubject,
  assignTeacherToBatch,
  assignTeacherToTrade,
  removeTeacherAssignment,
  createStudent,
  createTeacher,
  bulkImportStudents,
  assignRole,
  enableDisableUser,
  softDeleteStudent,
  deleteStudent,
  softDeleteTeacher,
  updateStudent,
  updateTeacher,
  getStudent,
  listStudents,
  listTeachers,
  processAttendance,
  attendancePermissionRequest,
  studentAdditionRequest,
  resolveUsername,
  listStudentAdditionRequests,
  approveStudentAdditionRequest,
  rejectStudentAdditionRequest,
  authenticateDevice,
  receiveRfidEvent,
  processMachineAttendance,
};

// The frontend bulk-import service calls this endpoint `importStudents`
// (frontend/src/services/studentService.js); register it as an alias of the
// specified bulkImportStudents name so both transports work.
module.exports.handlers = {
  createTrade,
  updateTrade,
  createBatch,
  updateBatch,
  createSubject,
  updateSubject,
  deactivateSubject,
  assignTeacherToBatch,
  assignTeacherToTrade,
  removeTeacherAssignment,
  createStudent,
  createTeacher,
  bulkImportStudents,
  importStudents: bulkImportStudents,
  assignRole,
  enableDisableUser,
  softDeleteStudent,
  deleteStudent,
  softDeleteTeacher,
  updateStudent,
  updateTeacher,
  getStudent,
  listStudents,
  listTeachers,
  processAttendance,
  attendancePermissionRequest,
  studentAdditionRequest,
  resolveUsername,
  listStudentAdditionRequests,
  approveStudentAdditionRequest,
  rejectStudentAdditionRequest,
  authenticateDevice,
  receiveRfidEvent,
  processMachineAttendance,
  healthCheck,
};

// Keep tree-shaken imports referenced (used via ctx helpers in server.js).
void getCallerUser;
void requirePrincipal;
void requireTeacherOrAbove;
void requireAnyAuthenticated;
