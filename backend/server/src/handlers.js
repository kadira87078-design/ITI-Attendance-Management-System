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

const { randomBytes, createHash, timingSafeEqual, randomInt } = require("crypto");
const { admin, adminAuth, adminDb } = require("./admin");
const {
  HttpError,
  isValidStatus,
  USER_STATUSES,
  hasPermission,
  getCallerUser,
  requirePrincipal,
  requireAdminOrTeacher,
  requireTeacherOrAbove,
  requireAnyAuthenticated,
} = require("./authz");
const { logAudit, AuditAction } = require("./audit");
const {
  createSyncAttendanceHandler,
  createPreviewSyncMappingHandler,
  listStudentsUsingSync: listStudentsUsingSyncImpl,
  getStudentAttendanceHistoryUsingSync: getStudentAttendanceHistoryUsingSyncImpl,
  createStudentMasterSyncHandler,
  createPreviewStudentMasterSyncHandler,
  mirrorDailyAttendance,
} = require("./attendanceSync");
const {
  getTeacherScope,
  hasTeacherScope,
  matchesTeacherScope,
  listStudentsInScope,
  tradeAssignmentId,
  batchAssignmentId,
} = require("./scopes");
const { findProfile, ALL_PROFILE_COLLECTIONS } = require("./collections");
const {
  allocateStudentUniqueId,
  addStudentUniqueIdRetirement,
  isValidStudentUniqueId,
} = require("./studentUniqueId");
function statusFromProfile(data){ const d=data||{}; return typeof d.isActive==="boolean" ? (d.isActive?"ACTIVE":"INACTIVE") : (d.status||"INACTIVE"); }
// Display/filter status for a profile document. New writes keep both `status`
// and `isActive` in sync; legacy records may only carry `isActive` (or only
// `status`). SUSPENDED is preserved even though its isActive is false.
function profileStatusOf(data) {
  const d = data || {};
  if (d.status === "SUSPENDED") return "SUSPENDED";
  if (typeof d.isActive === "boolean") return d.isActive ? "ACTIVE" : "INACTIVE";
  if (isValidStatus(d.status)) return d.status;
  return "";
}
function registryRef(loginId){ return loginId ? adminDb.collection("login_id_registry").doc(String(loginId)) : null; }
async function findProfilesByField(field,value){
  const out=[];
  for(const cn of ALL_PROFILE_COLLECTIONS){ const snap=await adminDb.collection(cn).where(field,"==",value).limit(5).get(); snap.docs.forEach(d=>out.push({id:d.id,collectionName:cn,data:d.data()||{}})); }
  return out;
}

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

// Roll Numbers are numeric-only (digits 0-9, leading zeros preserved).
// Applied consistently at creation, edit, addition-request and bulk import;
// never silently strip invalid characters.
const ROLL_NUMERIC_REGEX = /^[0-9]+$/;

function assertNumericRollNumber(rollNumber) {
  if (!ROLL_NUMERIC_REGEX.test(String(rollNumber || "").trim())) {
    throw new HttpError(
      "invalid-argument",
      "Roll Number must contain digits only (0–9).",
    );
  }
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
  const found = await findProfilesByField("username", username);
  if (found.some((doc) => doc.id !== excludeUid)) {
    throw new HttpError("already-exists", `Username "${username}" is already taken.`);
  }
}

// Phase 7: ADMIN-only email management. Emails are normalized to lowercase,
// must be unique across Firebase Auth and the Firestore mirrors, and are
// synchronized Auth <-> Firestore by the update handlers (Firestore commit
// first, then Auth; Auth failure rolls the Firestore email back so an
// existing address is never lost by a failed update).
function normalizeEmailInput(value) {
  if (!isNonEmptyString(value)) {
    throw new HttpError("invalid-argument", "Email must be a non-empty string.");
  }
  const normalizedEmail = String(value).trim().toLowerCase();
  if (!EMAIL_REGEX.test(normalizedEmail)) {
    throw new HttpError("invalid-argument", "Invalid email address.");
  }
  return normalizedEmail;
}

async function assertEmailAvailable(normalizedEmail, excludeUid) {
  if (typeof adminAuth.getUserByEmail === "function") {
    try {
      const existing = await adminAuth.getUserByEmail(normalizedEmail);
      if (existing && existing.uid !== excludeUid) {
        throw new HttpError("already-exists", `An account with email ${normalizedEmail} already exists.`);
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (!err || err.code !== "auth/user-not-found") {
        throw new HttpError("internal", "Failed to verify email availability. Please try again.");
      }
    }
  }
  for (const collectionName of ALL_PROFILE_COLLECTIONS) {
    const snap = await adminDb.collection(collectionName).where("email", "==", normalizedEmail).limit(5).get();
    const conflict = snap.docs.some((doc) => {
      const data = doc.data() || {};
      return doc.id !== excludeUid && data.uid !== excludeUid;
    });
    if (conflict) {
      throw new HttpError("already-exists", `An account with email ${normalizedEmail} already exists.`);
    }
  }
}

// Phase 7: student Login IDs (ROLL+TRADE@LMIT) are unique because rolls
// are unique, but verify explicitly before any write that (re)assigns one
// so a collision can never silently alias two students at sign-in.
async function assertLoginIdAvailable(loginId, excludeDocId, excludeUid) {
  if (!loginId) return;
  const reg = await registryRef(loginId).get();
  if (reg.exists && (reg.data() || {}).accountUid !== excludeUid && reg.id !== excludeDocId) {
    throw new HttpError("already-exists", `Login ID ${loginId} already exists.`);
  }
  for (const collectionName of ALL_PROFILE_COLLECTIONS) {
    const snap = await adminDb.collection(collectionName).where("loginId", "==", loginId).limit(5).get();
    const conflict = snap.docs.some((doc) => {
      const data = doc.data() || {};
      return doc.id !== excludeDocId && doc.id !== excludeUid && data.uid !== excludeUid;
    });
    if (conflict) {
      throw new HttpError("already-exists", `Login ID ${loginId} already exists.`);
    }
  }
}

async function changeAuthEmail(authUid, newEmail) {
  try {
    await adminAuth.updateUser(authUid, { email: newEmail });
  } catch (err) {
    if (err && err.code === "auth/email-already-exists") {
      throw new HttpError("already-exists", `An account with email ${newEmail} already exists.`);
    }
    throw new HttpError("internal", "Failed to update the authentication email.");
  }
}

async function rollbackAuthEmail(authUid, oldEmail) {
  if (oldEmail && EMAIL_REGEX.test(oldEmail)) {
    try {
      await adminAuth.updateUser(authUid, { email: oldEmail });
    } catch (err) {
      console.error("Failed to roll back Auth email after Firestore rollback.", err);
    }
  }
}

// Canonical phone-number policy (enforced for every user type):
// trim, allow only digits plus common separators (spaces, hyphens, dots,
// parentheses) and an optional leading "+", then store/compare the digits
// only. A non-empty phone must contain 7-15 digits. This makes
// "+91 98765-43210" and "919876543210" the same number for uniqueness while
// leaving existing records untouched until they are explicitly edited.
function normalizePhoneNumber(value) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw new HttpError("invalid-argument", "Phone number must be a string.");
  }
  const raw = value.trim();
  if (!raw) return "";
  if (!/^\+?[0-9\s().-]+$/.test(raw)) {
    throw new HttpError(
      "invalid-argument",
      "Phone number may contain only digits, spaces, hyphens, dots, parentheses and an optional leading +.",
    );
  }
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) {
    throw new HttpError(
      "invalid-argument",
      "Phone number must contain between 7 and 15 digits.",
    );
  }
  return digits;
}

// New registrations must carry a valid phone number (Phase 2 decision).
// Existing accounts without one are never forced or backfilled with invented
// numbers; they gain uniqueness enforcement the next time a phone is set.
function requirePhoneNumber(value) {
  const normalized = normalizePhoneNumber(value);
  if (!normalized) {
    throw new HttpError(
      "invalid-argument",
      "Phone number is required for new user registration. Enter a valid phone number (7-15 digits).",
    );
  }
  return normalized;
}

const STUDENT_CONTACT_MESSAGE =
  "Your contact details cannot be edited directly. Please contact your administrator for assistance.";

function phoneIndexId(normalizedPhone) {
  return normalizedPhone;
}

async function findPhoneConflict(normalizedPhone, excludeUid) {
  if (!normalizedPhone) return null;
  const collections = ALL_PROFILE_COLLECTIONS;
  for (const collectionName of collections) {
    let snap;
    try {
      snap = await adminDb
        .collection(collectionName)
        .where("phoneNormalized", "==", normalizedPhone)
        .limit(5)
        .get();
    } catch {
      // Legacy/mocked databases may not support the query; the unique index
      // transaction below remains the authoritative concurrency guard.
      continue;
    }
    if (snap && !snap.empty) {
      const conflict = snap.docs.find((doc) => {
        const data = doc.data() || {};
        return doc.id !== excludeUid && data.uid !== excludeUid;
      });
      if (conflict) {
        return { collection: collectionName, id: conflict.id, data: conflict.data() || {} };
      }
    }
    // Backward compatibility: records created before phoneNormalized was
    // introduced only have the raw `phone` field. Scan them best-effort and
    // compare using the same canonical normalization so uniqueness is still
    // enforced across legacy and new accounts (even when the owner already
    // has a normalized match in the same collection).
    try {
      const legacySnap = await adminDb.collection(collectionName).limit(5000).get();
      const legacyConflict = (legacySnap.docs || []).find((doc) => {
        const data = doc.data() || {};
        if (doc.id === excludeUid || data.uid === excludeUid) return false;
        if (typeof data.phone !== "string" || !data.phone.trim()) return false;
        try {
          return normalizePhoneNumber(data.phone) === normalizedPhone;
        } catch {
          return false;
        }
      });
      if (legacyConflict) {
        return {
          collection: collectionName,
          id: legacyConflict.id,
          data: legacyConflict.data() || {},
        };
      }
    } catch {
      // Ignore scan failures; newer records are covered by phoneNormalized.
    }
  }
  return null;
}

function phoneConflictError() {
  return new HttpError(
    "already-exists",
    "This phone number is already registered to another user. Please use a different phone number.",
  );
}

async function releasePhoneNumber(phone, ownerUid) {
  let normalized;
  try {
    normalized = normalizePhoneNumber(phone);
  } catch {
    return;
  }
  if (!normalized || !ownerUid) return;
  const ref = adminDb.collection("phone_index").doc(phoneIndexId(normalized));
  try {
    await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists && (snap.data() || {}).uid === ownerUid) {
        tx.delete(ref);
      }
    });
  } catch (err) {
    console.error("Failed to release phone uniqueness index.", err);
  }
}

// Reserves a normalized phone in a Firestore transaction against the
// dedicated phone_index collection. Two concurrent requests for the same
// number conflict on this single document, so only one can commit.
async function reservePhoneNumber(phone, ownerUid, previousPhone = "") {
  if (!ownerUid) throw new HttpError("invalid-argument", "A user id is required.");
  const normalized = normalizePhoneNumber(phone);
  let previousNormalized = "";
  try {
    previousNormalized = normalizePhoneNumber(previousPhone);
  } catch {
    previousNormalized = "";
  }
  if (!normalized) {
    if (previousNormalized) await releasePhoneNumber(previousNormalized, ownerUid);
    return "";
  }
  const conflict = await findPhoneConflict(normalized, ownerUid);
  if (conflict) throw phoneConflictError();

  const nextRef = adminDb.collection("phone_index").doc(phoneIndexId(normalized));
  const prevRef =
    previousNormalized && previousNormalized !== normalized
      ? adminDb.collection("phone_index").doc(phoneIndexId(previousNormalized))
      : null;
  await adminDb.runTransaction(async (tx) => {
    const nextSnap = await tx.get(nextRef);
    if (nextSnap.exists && (nextSnap.data() || {}).uid !== ownerUid) {
      throw phoneConflictError();
    }
    let prevSnap = null;
    if (prevRef) prevSnap = await tx.get(prevRef);
    tx.set(nextRef, {
      phoneNormalized: normalized,
      uid: ownerUid,
      updatedAt: new Date(),
    });
    if (prevRef && prevSnap && prevSnap.exists && (prevSnap.data() || {}).uid === ownerUid) {
      tx.delete(prevRef);
    }
  });
  return normalized;
}

// Self-service profile edit policy (enforced server-side by
// updateOwnProfile; direct client writes to users/students/teachers are
// denied in Firestore rules):
//   - ADMIN / PRINCIPAL: own display name, phone, home address
//   - TEACHER: nothing self-service (contact details and display name are
//     predefined and Administrator-managed; teachers may only view them)
//   - STUDENT: nothing (contact details are Administrator-managed)
const SELF_PROFILE_EDITABLE_FIELDS = {
  ADMIN: ["name", "phone", "address"],
  PRINCIPAL: ["name", "phone", "address"],
  TEACHER: [],
  STUDENT: [],
};

function allowedSelfProfileFields(role) {
  return [...(SELF_PROFILE_EDITABLE_FIELDS[role] || [])];
}

function assertSelfProfileFieldsAllowed(role, data) {
  const allowed = allowedSelfProfileFields(role);
  const payload = data && typeof data === "object" && !Array.isArray(data) ? data : {};
  const keys = Object.keys(payload).filter((key) => payload[key] !== undefined);
  for (const key of keys) {
    if (!allowed.includes(key)) {
      if (role === "STUDENT") {
        throw new HttpError("permission-denied", STUDENT_CONTACT_MESSAGE);
      }
      throw new HttpError(
        "permission-denied",
        `You are not allowed to edit "${key}" on your own profile.`,
      );
    }
  }
  return keys;
}

async function updateOwnProfile(ctx) {
  const caller = await ctx.requireAnyAuthenticated();
  const rawData = ctx.data;
  if (rawData !== undefined && rawData !== null && (typeof rawData !== "object" || Array.isArray(rawData))) {
    throw new HttpError("invalid-argument", "Profile update payload must be an object.");
  }
  const data = rawData || {};
  const keys = assertSelfProfileFieldsAllowed(caller.role, data);
  const uid = caller.uid;

  const foundProfile = await findProfile(adminDb, uid, caller.role);
  if (!foundProfile) {
    throw new HttpError("not-found", "User profile not found.");
  }
  if (foundProfile.role !== caller.role) {
    throw new HttpError("permission-denied", "Insufficient permissions for this operation.");
  }
  const userRef = foundProfile.ref;
  const currentUser = foundProfile.data || {};

  const updateData = { updatedAt: new Date() };
  const profileUpdates = {};
  let roleDocRef = null;
  let previousPhone = typeof currentUser.phone === "string" ? currentUser.phone : "";
  let authDisplayName = null;

  if (caller.role === "TEACHER") {
    roleDocRef = adminDb.collection("Teachers").doc(uid);
    const teacherDoc = await roleDocRef.get();
    if (!teacherDoc.exists) {
      throw new HttpError("not-found", "Teacher record is missing.");
    }
    if (!previousPhone) previousPhone = (teacherDoc.data() || {}).phone || "";
  }

  if (keys.includes("name")) {
    if (!isNonEmptyString(data.name)) {
      throw new HttpError("invalid-argument", "Name must be a non-empty string.");
    }
    const trimmedName = String(data.name).trim();
    if (trimmedName.length > 120) {
      throw new HttpError("invalid-argument", "Name must be 120 characters or fewer.");
    }
    updateData.name = trimmedName;
    authDisplayName = trimmedName;
  }

  if (keys.includes("address")) {
    if (typeof data.address !== "string") {
      throw new HttpError("invalid-argument", "Address must be a string.");
    }
    const trimmedAddress = data.address.trim();
    if (trimmedAddress.length > 500) {
      throw new HttpError("invalid-argument", "Address must be 500 characters or fewer.");
    }
    updateData.address = trimmedAddress;
    if (roleDocRef) profileUpdates.address = trimmedAddress;
  }

  let nextPhone = null;
  if (keys.includes("phone")) {
    nextPhone = normalizePhoneNumber(data.phone);
    updateData.phone = nextPhone;
    updateData.phoneNormalized = nextPhone;
    if (roleDocRef) {
      profileUpdates.phone = nextPhone;
      profileUpdates.phoneNormalized = nextPhone;
    }
  }

  let reservedPhone = false;
  if (nextPhone !== null) {
    await reservePhoneNumber(nextPhone, uid, previousPhone);
    reservedPhone = true;
  }

  const now = updateData.updatedAt;
  try {
    const batch = adminDb.batch();
    batch.update(userRef, updateData);
    if (roleDocRef && Object.keys(profileUpdates).length > 0) {
      batch.update(roleDocRef, { ...profileUpdates, updatedAt: now });
    }
    await batch.commit();
  } catch (err) {
    if (reservedPhone) {
      try {
        await reservePhoneNumber(previousPhone, uid, nextPhone || "");
      } catch {
        // Best-effort index rollback; the original failure is returned.
      }
    }
    if (err instanceof HttpError) throw err;
    throw new HttpError("internal", "Could not update your profile. Please try again.");
  }

  if (authDisplayName) {
    try {
      await adminAuth.updateUser(uid, { displayName: authDisplayName });
    } catch (err) {
      console.error("Failed to sync Auth displayName after profile update.", err);
    }
  }

  try {
    await logAudit({
      actorUid: uid,
      targetUid: uid,
      action: AuditAction.USER_UPDATED,
      details: {
        selfService: true,
        updatedFields: keys,
        updatedBy: uid,
      },
    });
  } catch (err) {
    console.error("Failed to write audit log for updateOwnProfile.", err);
  }

  const updated = (await userRef.get()).data() || {};
  return {
    uid,
    name: updated.name || "",
    phone: updated.phone || "",
    address: updated.address || "",
    updatedFields: keys,
    notice: "Profile updated successfully.",
  };
}

function optionalProfileFields(row, dateFields) {
  const out = {};
  const stringFields = ["phone", "address", "parentGuardianName", "parentGuardianPhone", "joiningDate", "designation"];
  for (const field of stringFields) {
    if (row && row[field] !== undefined && row[field] !== null) {
      if (typeof row[field] !== "string") {
        throw new HttpError("invalid-argument", `${field} must be a string.`);
      }
      const v = row[field].trim();
      if (v) out[field] = v;
    }
  }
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

// Resolves the Firebase Auth credentials for a student account.
//
// The email is always entered manually by ADMIN (Phase 7 Correction) for
// direct creation, bulk import, and sync alike — never generated. Bulk/
// sync rows carry the manual email but no credential contract, so the
// fixed initial-password policy ("student") applies when no password is
// supplied; imported accounts can sign in with Login ID + "student".
// Phase 7 Correction: emails are entered manually by ADMIN and are NEVER
// generated. Login ID (ROLL+TRADE@LMIT) and email are separate identifiers;
// the email below is only ever the ADMIN-entered address (normalized).
// Passwords keep the fixed initial policy "student" when the caller does
// not supply one (bulk/sync rows carry a manual email but no credential
// contract); a supplied password is validated as before.
function resolveStudentCredentials({
  email,
  password,
  confirmPassword,
  normalizedRollNumber,
  useProvidedCredentials,
}) {
  void normalizedRollNumber;
  void useProvidedCredentials;
  // Email is optional; if supplied it must be valid. Missing email stays
  // "" (stored/displayed as empty); provisionStudent substitutes an
  // internal placeholder only for the Firebase Auth account itself.
  if (email && typeof email === "string" && !EMAIL_REGEX.test(email.trim())) {
    throw new HttpError("invalid-argument", "Invalid email address.");
  }
  const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  const hasSuppliedPassword =
    password !== undefined && password !== null && password !== "";
  if (!hasSuppliedPassword) {
    return {
      normalizedEmail,
      passwordForAuth: "student",
      credentialNotice:
        "Account created with initial credentials (Login ID + initial password policy); distribute via the credential sheet.",
    };
  }
  if (typeof password !== "string") {
    throw new HttpError("invalid-argument", "Password is required.");
  }
  if (password.length < 6) {
    throw new HttpError("invalid-argument", "Password must be at least 6 characters.");
  }
  if (confirmPassword !== undefined && confirmPassword !== password) {
    throw new HttpError(
      "invalid-argument",
      "Password and confirm password must match.",
    );
  }
  return {
    normalizedEmail,
    passwordForAuth: password,
    credentialNotice: null,
  };
}

// Detects whether a createStudent request carries manually entered
// credentials. The email is always required (manual entry, Phase 7
// Correction); the password may be omitted by bulk/sync callers, in which
// case the fixed initial policy "student" applies in the resolver.
function studentUsesProvidedCredentials(row) {
  if (!row || typeof row !== "object") return false;
  return Boolean(row.email || row.password || row.confirmPassword);
}

// Daily attendance identity: one record per student per day (subjects are
// not part of this model). Legacy subject-suffixed documents are still
// detected via findDuplicateAttendance's student+date query.
function attendanceDocId(studentUid, date) {
  return `${studentUid}_${date}`;
}


// Replica of findDuplicateAttendance() in attendance/preventDuplicates.ts.
async function findDuplicateAttendance(query) {
  const col = adminDb.collection("attendance_records");
  const [byStudentId, byLegacy] = await Promise.all([
    col.where("studentId", "==", query.studentUid).where("date", "==", query.date).get(),
    col.where("studentUid", "==", query.studentUid).where("date", "==", query.date).get(),
  ]);
  const snapshot = { docs: [...byStudentId.docs, ...byLegacy.docs.filter((d) => !byStudentId.docs.some((x) => x.id === d.id))] };

  for (const doc of snapshot.docs) {
    if (query.excludeRecordId && doc.id === query.excludeRecordId) {
      continue;
    }
    // Daily model: any existing record for this student+date (including
    // legacy subject-scoped documents) is the duplicate; subjectId in the
    // query is ignored for backwards compatibility.
    return { recordId: doc.id, data: doc.data() };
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
// Student identity: the students document ID is studentKey
// (studentname_rollnumber, assigned at creation and immutable thereafter);
// the Firebase Auth UID is stored in the document's `uid` field and the
// users/{uid} profile is unchanged. Legacy students keyed by Auth UID
// remain resolvable by either identifier.
// ---------------------------------------------------------------------------

function studentKeyFromNameRoll(name, rollNumber) {
  const slug = String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const roll = String(rollNumber || "").trim().toUpperCase();
  return slug && roll ? `${slug}_${roll}` : null;
}

async function resolveStudentDoc(identifier) {
  if (!isNonEmptyString(identifier)) return null;
  const id = identifier.trim();
  const direct = await adminDb.collection("Students").doc(id).get();
  if (direct.exists) return direct;
  const studentsCol = adminDb.collection("Students");
  if (typeof studentsCol.where !== "function") return null;
  const byUid = await studentsCol.where("uid", "==", id).limit(1).get();
  if (!byUid.empty) return byUid.docs[0];
  return null;
}

async function resolveStudentRef(identifier) {
  const resolved = await resolveStudentDoc(identifier);
  const docId = resolved ? resolved.id : String(identifier || "").trim();
  return adminDb.collection("Students").doc(docId);
}

function studentAuthUidFromDoc(studentDoc, fallback) {
  const data = (studentDoc && typeof studentDoc.data === "function" && studentDoc.data()) || {};
  return data.uid || (studentDoc && studentDoc.id) || fallback || "";
}

async function mirrorDailyAttendanceForRecord(studentAuthUid, date, inTime, outTime) {
  try {
    await mirrorDailyAttendance(adminDb, studentAuthUid, date, inTime, outTime);
  } catch (err) {
    console.error("Failed to mirror daily attendance record.", err);
  }
}
function attendanceTimeValue(date, value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value === "object" && typeof value.toDate === "function") return value;
  const text = String(value);
  const m = text.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const dt = new Date(`${date}T${m[1].padStart(2, "0")}:${m[2]}:${(m[3] || "00").padStart(2, "0")}`);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

// Overlays lean students/{id}/attendance/{date} times (inTime/outTime)
// onto legacy-shaped report/history records. Best effort per record: the
// legacy attendance_records document stays authoritative for status and
// is returned untouched when no lean copy exists.
function overlayDailyAttendance(records) {
  return (records || []).map((record) => ({
    ...record,
    studentId: record.studentId || record.studentUid || "",
    studentUid: record.studentUid || record.studentId || "",
    inTime: record.inTime ?? record.checkInTime ?? null,
    outTime: record.outTime ?? record.checkOutTime ?? null,
    checkInTime: record.checkInTime ?? record.inTime ?? null,
    checkOutTime: record.checkOutTime ?? record.outTime ?? null,
  }));
}

// ---------------------------------------------------------------------------
// Account status synchronization (port of users/accountStatus.ts)
// ---------------------------------------------------------------------------

async function applyAccountStatus(targetUid, status, options = {}) {
  const foundProfile = await findProfile(adminDb, targetUid);
  const studentRef = await resolveStudentRef(targetUid);
  const teacherRef = adminDb.collection("Teachers").doc(targetUid);

  const [studentDoc, teacherDoc] = await Promise.all([studentRef.get(), teacherRef.get()]);

  if (!foundProfile && options.requireProfile !== false) {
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

  const updatedPaths = new Set();
  const queueStatusUpdate = (ref, exists) => {
    if (!exists || updatedPaths.has(ref.path)) return;
    updatedPaths.add(ref.path);
    batch.update(ref, { status, isActive: status === "ACTIVE", updatedAt: now });
  };
  if (foundProfile) queueStatusUpdate(foundProfile.ref, true);
  queueStatusUpdate(studentRef, studentDoc.exists);
  queueStatusUpdate(teacherRef, teacherDoc.exists);
  if (updatedPaths.size > 0) { await batch.commit(); }
  const role = foundProfile ? foundProfile.role : null;

  return { uid: targetUid, status, role };
}

// ---------------------------------------------------------------------------
// Provisioning (shared by createStudent/createTeacher and bulk import)
// ---------------------------------------------------------------------------

// Derives a valid username (3-32 chars) from a roll number for accounts
// created without an explicit username. Normal rolls keep their sanitized
// form unchanged; very short rolls get a prefix and very long rolls get a
// deterministic hash suffix, so a valid roll can never fail creation on
// the derived username alone. (Supplied usernames still face full checks.)
function deriveStudentUsername(normalizedRollNumber) {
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

async function provisionStudent(caller, row, options = {}) {
  const checkTradeBatchExists = Boolean(options && options.checkTradeBatchExists);
  // Direct account creation (createStudent) uses the ADMIN-entered email
  // and password. Bulk import/sync rows must carry a manually entered
  // email; the initial password defaults to the "student" policy.
  const useProvidedCredentials = Boolean(options && options.useProvidedCredentials);
  const {
    name,
    tradeId,
    batchId,
    rollNumber,
    deviceUserId,
    status,
    username,
    email,
    password,
    confirmPassword,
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

  // Trade and Batch are independent optional scopes: a student may have
  // only a trade, only a batch (legacy), or neither (unassigned).
  const hasTrade = typeof tradeId === "string" && tradeId.trim().length > 0;
  const hasBatch = typeof batchId === "string" && batchId.trim().length > 0;

  if (!rollNumber || typeof rollNumber !== "string" || rollNumber.trim().length === 0) {
    throw new HttpError("invalid-argument", "Roll number is required.");
  }
  const normalizedRollNumber = rollNumber.trim().toUpperCase();
  assertNumericRollNumber(normalizedRollNumber);

  // Direct website creation requires a Trade: the approved Login ID format
  // is {RollNumber}{Trade}@LMIT, so no valid Login ID (and no registry
  // entry) can be produced without one. Enforced before any Auth account
  // is created. Bulk/sync/update paths do not pass requireTrade and keep
  // their existing unassigned-student behavior.
  if (options && options.requireTrade && !hasTrade) {
    throw new HttpError(
      "invalid-argument",
      "Trade is required to create a student account. A Login ID ({RollNumber}{Trade}@LMIT) cannot be generated without a trade.",
    );
  }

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
  const normalizedUsername =
    username !== undefined && username !== null && String(username).trim() !== ""
      ? normalizeUsername(username)
      : deriveStudentUsername(normalizedRollNumber);
  validateUsernameFormat(normalizedUsername);
  await assertUsernameAvailable(normalizedUsername, null);
  const studentOptionalFields = optionalProfileFields(row, {
    dateOfBirth: "Date of birth",
    admissionDate: "Admission date",
  });
  // Normalize once; reserved atomically against phone_index after Auth
  // creation so rollback can clean up both the Auth user and the index.
  // Direct/bulk/sync registrations pass requirePhone (Phase 2: every new
  // registration must have a valid, unique phone number).
  const studentPhone =
    options && options.requirePhone
      ? requirePhoneNumber(row && row.phone)
      : normalizePhoneNumber(row && row.phone);
  if (studentPhone) {
    studentOptionalFields.phone = studentPhone;
    studentOptionalFields.phoneNormalized = studentPhone;
  } else {
    delete studentOptionalFields.phone;
  }

  // Phase 2.2 (B2): trade document IDs are canonical (upper-case codes).
  // Always store the actual trade document ID, never caller-case input, so
  // student trade visibility/count queries match exactly.
  let canonicalTradeId = hasTrade ? tradeId.trim().toUpperCase() : "";
  if (checkTradeBatchExists && (hasTrade || hasBatch)) {
    if (hasTrade) {
      const tradeDoc = await adminDb
        .collection("Trades")
        .doc(tradeId.trim().toUpperCase())
        .get();
      if (!tradeDoc.exists) {
        throw new HttpError("not-found", "Specified trade does not exist.");
      }
      canonicalTradeId = tradeDoc.id;
    }
    if (hasBatch) {
      const batchDoc = await adminDb.collection("batches").doc(batchId.trim()).get();
      if (!batchDoc.exists) {
        throw new HttpError("not-found", "Specified batch does not exist.");
      }
    }
  }

  const rollNumberSnapshot = await adminDb
    .collection("Students")
    .where("rollNumber", "==", normalizedRollNumber)
    .get();

  if (!rollNumberSnapshot.empty) {
    throw new HttpError(
      "already-exists",
      `A student with roll number ${normalizedRollNumber} already exists.`,
    );
  }
  if (canonicalTradeId) {
    await assertLoginIdAvailable(`${normalizedRollNumber}${canonicalTradeId}@LMIT`, null, null);
  }

  const { normalizedEmail, passwordForAuth, credentialNotice } =
    resolveStudentCredentials({
      email,
      password,
      confirmPassword,
      normalizedRollNumber,
      useProvidedCredentials,
    });

  // Email is optional in the student record, but Firebase Auth requires
  // an email per account: when none was supplied, use a unique internal
  // placeholder derived from the (unique) username for Auth only. The
  // stored/displayed email remains "" and a real address can replace the
  // placeholder later via updateStudent's Auth email change.
  const authEmail = normalizedEmail || `student-${normalizedUsername}@lmit.internal`;

  // Phase 7: fail fast on generated/provided email collisions before any
  // Auth user is created (Auth still authoritative via createUser below).
  await assertEmailAvailable(authEmail, null);

  let userRecord;
  try {
    userRecord = await adminAuth.createUser({
      email: authEmail,
      emailVerified: false,
      displayName: normalizedName,
      password: passwordForAuth,
      disabled: userStatus !== "ACTIVE",
    });
  } catch (err) {
    if (err && typeof err === "object" && err.code === "auth/email-already-exists") {
      throw new HttpError(
        "already-exists",
        `An account with email ${authEmail} already exists.`,
      );
    }
    throw new HttpError("internal", "Failed to create the Authentication account.");
  }

  let studentDocId = userRecord.uid;
  let studentUniqueId = null;
  let reservedStudentPhone = "";
  try {
    await adminAuth.setCustomUserClaims(userRecord.uid, { role: "STUDENT" });
    if (studentPhone) {
      await reservePhoneNumber(studentPhone, userRecord.uid);
      reservedStudentPhone = studentPhone;
    }

    const now = new Date();
    const batch = adminDb.batch();
    // Permanent 5-digit Student Unique ID, allocated server-side only.
    // Independent of name/roll/trade/device ID/login ID; never user-chosen.
    studentDocId = userRecord.uid; // approved: doc ID = Auth UID
    studentUniqueId = await allocateStudentUniqueId(adminDb, {
      uid: userRecord.uid,
      studentDocId,
    });

    // Login ID: ROLLNUMBER+TRADE@LMIT (roll/trade are also the identity keys).
    // Unassigned students have no Login ID until a trade is assigned
    // (sign-in then works via username/email; see assignStudentToTrade).
    const loginId = hasTrade
      ? `${normalizedRollNumber}${canonicalTradeId}@LMIT`
      : null;
    batch.create(adminDb.collection("Students").doc(studentDocId), {
      name: normalizedName,
      studentUniqueId,
      loginId,
      email: normalizedEmail,
      phone: studentOptionalFields.phone || "",
      tradeId: canonicalTradeId,
      rollNumber: normalizedRollNumber,
      status: userStatus,
      isActive: userStatus === "ACTIVE",
      username: normalizedUsername,
      createdAt: now,
      updatedAt: now,
    });
    if (loginId) {
      batch.create(adminDb.collection("login_id_registry").doc(loginId), {
        role: "STUDENT",
        accountUid: userRecord.uid,
        createdAt: now,
      });
    }

    await batch.commit();
  } catch (err) {
    try {
      await adminAuth.deleteUser(userRecord.uid);
    } catch {
      // Best-effort rollback; original error is re-thrown below.
    }
    if (reservedStudentPhone) {
      await releasePhoneNumber(reservedStudentPhone, userRecord.uid);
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
        authEmail,
        rollNumber: normalizedRollNumber,
        tradeId: canonicalTradeId,
        batchId: hasBatch ? batchId.trim() : "",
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
    studentUniqueId,
    loginId: hasTrade
      ? `${normalizedRollNumber}${canonicalTradeId}@LMIT`
      : null,
    // Returned only to the authenticated ADMIN caller that just created
    // the account, for the one-time credential handoff dialog. Never
    // persisted to Firestore.
    initialPassword: passwordForAuth,
    name: normalizedName,
    rollNumber: normalizedRollNumber,
    tradeId: canonicalTradeId,
    batchId: hasBatch ? batchId.trim() : "",
    status: userStatus,
    notice: credentialNotice || "Account created.",
  };
}

// Pure: derives the teacher Login ID {Trade}{DDMMYYYY}@LMIT (e.g.
// ELECTRICAL15062026@LMIT) from a provisioning row, using the joining
// date (YYYY-MM-DD) stored on the record. The joining year is also
// returned for profile bookkeeping. A manually entered email (Phase 7
// Correction) plus trade + joining date are mandatory for teacher
// creation so a Login ID can be derived; the legacy no-trade flow is
// untouched and yields a null Login ID.
function resolveTeacherLoginId(row) {
  const input = row || {};
  const canonicalTradeId = input.tradeId ? String(input.tradeId).trim().toUpperCase() : "";
  let joiningYear = null;
  let joiningDateCompact = null;
  if (
    input.joiningYear !== undefined &&
    input.joiningYear !== null &&
    String(input.joiningYear).trim() !== ""
  ) {
    joiningYear = Number(String(input.joiningYear).trim());
    if (!Number.isInteger(joiningYear) || joiningYear < 1900 || joiningYear > 2100) {
      throw new HttpError("invalid-argument", "Joining year must be a 4-digit year.");
    }
  }
  if (input.joiningDate && /^\d{4}-\d{2}-\d{2}$/.test(String(input.joiningDate).trim())) {
    const iso = String(input.joiningDate).trim();
    joiningYear = Number(iso.slice(0, 4));
    joiningDateCompact = `${iso.slice(8, 10)}${iso.slice(5, 7)}${iso.slice(0, 4)}`;
  }
  if (canonicalTradeId && !joiningDateCompact) {
    throw new HttpError(
      "invalid-argument",
      "Joining date is required to generate the teacher Login ID ({Trade}{DDMMYYYY}@LMIT).",
    );
  }
  const loginId = canonicalTradeId && joiningDateCompact ? `${canonicalTradeId}${joiningDateCompact}@LMIT` : null;
  if (input.email && input.password && !loginId) {
    throw new HttpError(
      "invalid-argument",
      "Trade and joining date are required to generate the teacher Login ID ({Trade}{DDMMYYYY}@LMIT).",
    );
  }
  return { canonicalTradeId, joiningYear, joiningDateCompact, loginId };
}

// Generates the next sequential Login ID for PRINCIPAL/ADMIN accounts
// (PRINCIPAL001@LMIT, PRINCIPAL002@LMIT, ... / ADMIN001@LMIT, ...).
// Existence is checked against the login_id_registry so an already-issued
// ID is never reused; creation callers are admin-gated and low-concurrency.
async function nextSequentialLoginId(prefix) {
  for (let n = 1; n <= 999; n += 1) {
    const candidate = `${prefix}${String(n).padStart(3, "0")}@LMIT`;
    const snap = await registryRef(candidate).get();
    if (!snap.exists) return candidate;
  }
  throw new HttpError("internal", `Could not allocate a Login ID for prefix ${prefix}.`);
}

async function provisionTeacher(caller, row, options = {}) {
  const {
    name, tradeId, batchId, status, username, phone, address, joiningDate, designation,
    email, password, confirmPassword, teacherId: teacherIdInput,
  } = row || {};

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

  // Teacher Login ID is {Trade}{DDMMYYYY}@LMIT (e.g. ELECTRICAL15062026@LMIT).
  // It is mandatory now: accounts without one (legacy no-trade flow) could
  // never sign in by Login ID and blocked permanent deletion confirmation.
  const {
    canonicalTradeId,
    joiningYear: resolvedTeacherJoiningYear,
    joiningDateCompact,
    loginId: teacherLoginId,
  } = resolveTeacherLoginId(row);
  if (!teacherLoginId) {
    throw new HttpError(
      "invalid-argument",
      "Trade and joining date are required to generate the teacher Login ID ({Trade}{DDMMYYYY}@LMIT).",
    );
  }
  if (teacherLoginId) {
    const byLoginSnap = await registryRef(teacherLoginId).get();
    // Also scan teachers of this trade: a teacher with the same joining
    // date (derived from their stored joiningDate) would collide on the
    // same Login ID even if their loginId field predates this format.
    const sameTradeSnap = await adminDb
      .collection("Teachers")
      .where("tradeId", "==", canonicalTradeId)
      .get();
    const duplicateTeacher = sameTradeSnap.docs.some((doc) => {
      const d = doc.data() || {};
      if (d.loginId && String(d.loginId).toUpperCase() === teacherLoginId) return true;
      if (d.joiningDate && /^\d{4}-\d{2}-\d{2}$/.test(String(d.joiningDate).trim())) {
        const iso = String(d.joiningDate).trim();
        return `${iso.slice(8, 10)}${iso.slice(5, 7)}${iso.slice(0, 4)}` === joiningDateCompact;
      }
      return false;
    });
    if (byLoginSnap.exists || duplicateTeacher) {
      throw new HttpError(
        "already-exists",
        `A teacher account with Login ID ${teacherLoginId} already exists.`,
      );
    }
  }

  // Phase 7 Correction: the email is entered manually by ADMIN and is
  // NEVER generated. It is required and validated before any Auth user is
  // created; the identical normalized value is stored in Auth + Firestore.
  // Password keeps the existing teacher policy: a supplied password is
  // validated, otherwise the fixed initial policy "teacher" applies.
  const normalizedEmail = normalizeEmailInput(email);
  let passwordForAuth;
  if (password !== undefined && password !== null && password !== "") {
    if (typeof password !== "string") {
      throw new HttpError("invalid-argument", "Password must be a string.");
    }
    if (confirmPassword !== undefined && confirmPassword !== password) {
      throw new HttpError("invalid-argument", "Passwords do not match.");
    }
    if (password.length < 6) {
      throw new HttpError("invalid-argument", "Password must be at least 6 characters.");
    }
    passwordForAuth = password;
  } else {
    passwordForAuth = "teacher";
  }

  // Username defaults to the derived email local part; availability is
  // checked before any Auth user is created.
  const normalizedUsername =
    username !== undefined && username !== null && String(username).trim() !== ""
      ? normalizeUsername(username)
      : normalizedEmail.split("@")[0];
  validateUsernameFormat(normalizedUsername);
  await assertUsernameAvailable(normalizedUsername, null);
  // Phase 7: generated-email collision pre-check before Auth creation.
  await assertEmailAvailable(normalizedEmail, null);
  const teacherOptionalFields = optionalProfileFields(row, { joiningDate: "Joining date" });
  // Phase 2: new teacher registrations must carry a valid phone number.
  const teacherPhone =
    options && options.requirePhone
      ? requirePhoneNumber(row && row.phone)
      : normalizePhoneNumber(row && row.phone);
  if (teacherPhone) {
    teacherOptionalFields.phone = teacherPhone;
    teacherOptionalFields.phoneNormalized = teacherPhone;
  } else {
    delete teacherOptionalFields.phone;
  }

  let userRecord;
  try {
    userRecord = await adminAuth.createUser({
      email: normalizedEmail,
      emailVerified: false,
      displayName: normalizedName,
      password: passwordForAuth,
      disabled: userStatus !== "ACTIVE",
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
  let reservedTeacherPhone = "";

  try {
    await adminAuth.setCustomUserClaims(teacherId, { role: "TEACHER" });
    if (teacherPhone) {
      await reservePhoneNumber(teacherPhone, teacherId);
      reservedTeacherPhone = teacherPhone;
    }

    const now = new Date();
    const batch = adminDb.batch();

    const teacherDoc = {
      name: normalizedName,
      loginId: teacherLoginId,
      email: normalizedEmail,
      username: normalizedUsername,
      phone: teacherOptionalFields.phone || "",
      tradeId: canonicalTradeId || (tradeId ? trimString(tradeId) : ""),
      status: userStatus,
      isActive: userStatus === "ACTIVE",
      createdAt: now,
      updatedAt: now,
    };
    if (teacherOptionalFields.phoneNormalized) {
      teacherDoc.phoneNormalized = teacherOptionalFields.phoneNormalized;
    }
    if (teacherOptionalFields.joiningDate) {
      teacherDoc.joiningDate = teacherOptionalFields.joiningDate;
      teacherDoc.joiningYear =
        resolvedTeacherJoiningYear || Number(teacherOptionalFields.joiningDate.slice(0, 4));
    }
    if (teacherOptionalFields.designation) teacherDoc.designation = teacherOptionalFields.designation;
    if (teacherOptionalFields.address) teacherDoc.address = teacherOptionalFields.address;
    batch.create(adminDb.collection("Teachers").doc(teacherId), teacherDoc);
    if (teacherLoginId) {
      batch.create(adminDb.collection("login_id_registry").doc(teacherLoginId), {
        role: "TEACHER",
        accountUid: teacherId,
        createdAt: now,
      });
    }

    await batch.commit();
  } catch (err) {
    try {
      await adminAuth.deleteUser(teacherId);
    } catch {
      // Best-effort rollback; original error is re-thrown below.
    }
    if (reservedTeacherPhone) {
      await releasePhoneNumber(reservedTeacherPhone, teacherId);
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
    loginId: teacherLoginId,
    // Returned only to the authenticated ADMIN caller that just created
    // the account, for the one-time credential handoff dialog. Never
    // persisted to Firestore.
    initialPassword: passwordForAuth,
    name: normalizedName,
    status: userStatus,
    notice:
      "Account created. Distribute the Login ID and initial password policy via the credential sheet.",
  };
}

// ---------------------------------------------------------------------------
// Trades
// ---------------------------------------------------------------------------

// Trusted Trade listing (Phase 12B Task 6). Replaces the frontend's direct
// Firestore reads, which fail under the deny-by-default rules. Any ACTIVE
// authenticated user may list trades (same visibility as the previous
// rules-based read: ACTIVE users could read Trades); the
// optional status filter is honored only for ADMIN/PRINCIPAL, exactly as
// the former hybrid frontend implementation behaved. Enrollment counts are
// computed server-side and scoped per caller (admin/principal: exact;
// teacher: assigned trades only; student: own trade only) so no student
// information beyond counts is exposed.
async function listTrades(ctx) {
  const caller = await ctx.requireAnyAuthenticated();
  const data = ctx.data || {};
  let statusFilter = null;
  if (data.status !== undefined && data.status !== null && String(data.status).trim() !== "") {
    const normalized = String(data.status).trim().toUpperCase();
    if (!["ACTIVE", "INACTIVE", "SUSPENDED"].includes(normalized)) {
      throw new HttpError("invalid-argument", "Invalid status. Allowed values: ACTIVE, INACTIVE, SUSPENDED.");
    }
    if (caller.role === "ADMIN" || caller.role === "PRINCIPAL") {
      statusFilter = normalized;
    }
  }

  let tradesQuery = adminDb.collection("Trades");
  if (statusFilter) {
    tradesQuery = tradesQuery.where("status", "==", statusFilter);
  }
  const tradesSnap = await tradesQuery.get();
  const trades = tradesSnap.docs.map((doc) => ({ id: doc.id, ...(doc.data() || {}) }));

  const countMap = {};
  const countForTrades = async (tradeIds) => {
    if (!tradeIds.length) return;
    const wanted = new Set(tradeIds);
    const studentsSnap = await adminDb.collection("Students").get();
    studentsSnap.docs.forEach((doc) => {
      const tradeId = (doc.data() || {}).tradeId;
      if (typeof tradeId === "string" && wanted.has(tradeId)) {
        countMap[tradeId] = (countMap[tradeId] || 0) + 1;
      }
    });
  };

  // TEACHER callers only receive their assigned trades; STUDENT callers
  // only their own trade. ADMIN/PRINCIPAL keep the full list.
  let visibleTrades = trades;
  if (caller.role === "ADMIN" || caller.role === "PRINCIPAL") {
    await countForTrades(trades.map((t) => t.id));
  } else if (caller.role === "TEACHER") {
    const scope = await getTeacherScope(caller.uid);
    const assigned = new Set(scope.tradeIds.map((id) => String(id || "").trim().toUpperCase()));
    visibleTrades = trades.filter((t) => assigned.has(String(t.id || "").trim().toUpperCase()));
    await countForTrades(visibleTrades.map((t) => t.id));
  } else if (caller.role === "STUDENT") {
    const found = await findProfile(adminDb, caller.uid, "STUDENT");
    const ownTradeId = found && found.data ? String(found.data.tradeId || "").trim().toUpperCase() : "";
    visibleTrades = trades.filter((t) => String(t.id || "").trim().toUpperCase() === ownTradeId);
    if (visibleTrades.length > 0) countMap[visibleTrades[0].id] = 1;
  }

  return {
    trades: visibleTrades.map((trade) => ({ ...trade, currentEnrollment: countMap[trade.id] || 0 })),
    total: visibleTrades.length,
  };
}

// Teacher-assignment listing for the Assign page (Phase 12B Task 6).
// Replaces the frontend's direct read of the excluded legacy
// `teacher_assignments` collection (denied by the current rules). Guard
// mirrors the page's approved access (ADMIN/PRINCIPAL); mutations remain
// ADMIN-only via assignTeacherToTrade. The collection itself is a
// retained legacy workflow and is read here only through the backend.
async function listTeacherAssignments(ctx) {
  const caller = await ctx.requireAnyAuthenticated();
  if (caller.role !== "ADMIN" && caller.role !== "PRINCIPAL") {
    throw new HttpError("permission-denied", "Insufficient permissions for this operation.");
  }
  const snap = await adminDb.collection("teacher_assignments").get();
  const assignments = snap.docs.map((doc) => {
    const data = doc.data() || {};
    let createdAt = null;
    if (data.createdAt && typeof data.createdAt.toDate === "function") {
      try { createdAt = data.createdAt.toDate().toISOString(); } catch { createdAt = null; }
    } else if (typeof data.createdAt === "string") {
      createdAt = data.createdAt;
    }
    return {
      id: doc.id,
      teacherUid: typeof data.teacherUid === "string" ? data.teacherUid : "",
      tradeId: typeof data.tradeId === "string" ? data.tradeId : "",
      batchId: typeof data.batchId === "string" ? data.batchId : "",
      createdAt,
    };
  });
  return { assignments, total: assignments.length };
}

// Trade collection compatibility (Phase 2/5 reconciliation): canonical
// collection is `Trades` (origin lineage; all writes target it, with a
// best-effort lowercase mirror in createTrade). Legacy lowercase
// `trades` records are consulted by existence/duplicate checks so they
// are never silently ignored or duplicated. No data is migrated here.
const TRADE_COLLECTIONS = ["Trades", "trades"];

async function findTradeDocCompat(tradeId, db = adminDb) {
  const id = String(tradeId || "").trim().toUpperCase();
  if (!id) return null;
  for (const collectionName of TRADE_COLLECTIONS) {
    const snap = await db.collection(collectionName).doc(id).get();
    if (snap.exists) return snap;
  }
  return null;
}

async function tradeCodeExistsCompat(normalizedCode, db = adminDb) {
  for (const collectionName of TRADE_COLLECTIONS) {
    const snap = await db
      .collection(collectionName)
      .where("code", "==", normalizedCode)
      .limit(1)
      .get();
    if (!snap.empty) return true;
    const byId = await db.collection(collectionName).doc(normalizedCode).get();
    if (byId.exists) return true;
  }
  return false;
}

async function createTrade(ctx) {
  const caller = await ctx.requireAdmin();
  const { code, name, fullName, level, capacity, status } = ctx.data || {};

  if (!code || typeof code !== "string" || code.trim().length === 0) {
    throw new HttpError("invalid-argument", "Trade code is required.");
  }
  const normalizedCode = code.trim().toUpperCase();

  if (!name || typeof name !== "string" || name.trim().length === 0) {
    throw new HttpError("invalid-argument", "Trade name is required.");
  }
  const normalizedName = name.trim();

  // Duplicate guard spans canonical `Trades` and the legacy lowercase
  // `trades` mirror so neither collection can silently duplicate a code.
  for (const collectionName of ["Trades", "trades"]) {
    const tradeSnapshot = await adminDb
      .collection(collectionName)
      .where("code", "==", normalizedCode)
      .get();
    if (!tradeSnapshot.empty) {
      throw new HttpError(
        "already-exists",
        `A trade with code ${normalizedCode} already exists.`,
      );
    }
  }

  const tradeLevel = level ? trimString(level) : "Foundation";
  const tradeCapacity = capacity !== undefined ? Math.max(1, capacity) : 50;
  const tradeStatus = status ? trimString(status) : "ACTIVE";

  const tradeId = normalizedCode;
  const now = new Date();

  await adminDb.collection("Trades").doc(tradeId).set({
    code: normalizedCode,
    name: normalizedName,
    fullName: fullName ? trimString(fullName) : normalizedName,
    level: tradeLevel,
    capacity: tradeCapacity,
    status: tradeStatus,
    createdAt: now,
    updatedAt: now,
  });

  // Mirror to legacy lowercase `trades` (create-if-absent, best-effort)
  // so lowercase readers keep seeing new trades during transition.
  try {
    const mirrorRef = adminDb.collection("trades").doc(tradeId);
    if (!(await mirrorRef.get()).exists) {
      await mirrorRef.create({
        code: normalizedCode,
        name: normalizedName,
        fullName: fullName ? trimString(fullName) : normalizedName,
        level: tradeLevel,
        capacity: tradeCapacity,
        status: tradeStatus,
        createdAt: now,
        updatedAt: now,
      });
    }
  } catch { /* canonical write already succeeded; mirror is best-effort */ }

  const studentsInTrade = await adminDb
    .collection("Students")
    .where("tradeId", "==", normalizedCode)
    .get();

  const currentEnrollment = studentsInTrade.size;
  const overCapacity = tradeCapacity < currentEnrollment;

  await logAudit({
    actorUid: caller.uid,
    targetUid: tradeId,
    action: AuditAction.TRADE_CREATED,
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
  const caller = await ctx.requireAdmin();
  const { tradeId, name, fullName, level, capacity, status } = ctx.data || {};

  if (!tradeId || typeof tradeId !== "string" || tradeId.trim().length === 0) {
    throw new HttpError("invalid-argument", "Trade ID is required.");
  }
  const normalizedTradeId = tradeId.trim().toUpperCase();

  const tradeRef = adminDb.collection("Trades").doc(normalizedTradeId);
  const tradeDoc = await tradeRef.get();
  if (!tradeDoc.exists) {
    throw new HttpError("not-found", "Trade not found.");
  }

  const now = new Date();
  const updateData = { updatedAt: now };

  if (name !== undefined && typeof name === "string" && name.trim().length > 0) {
    updateData.name = name.trim();
    // Full Name is no longer collected by the UI: keep the stored legacy
    // fullName mirror in sync with the trade name unless a caller still
    // supplies an explicit fullName.
    if (!(typeof fullName === "string" && fullName.trim().length > 0)) {
      updateData.fullName = name.trim();
    }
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
      .collection("Students")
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
    action: AuditAction.TRADE_UPDATED,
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
  const caller = await ctx.requireAdmin();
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
    const tradeDoc = await adminDb.collection("Trades").doc(normalizedTradeId).get();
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
  const caller = await ctx.requireAdmin();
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
      .collection("Trades")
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
    action: AuditAction.BATCH_UPDATED,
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
// Permanent trade/batch deletion (ADMIN only, reference-checked)
// ---------------------------------------------------------------------------
// Mirrors permanentDeleteStudent: a pure plan function decides what may be
// deleted. Unlike student deletion there is NO cascade and NO Auth account:
// when any live or historical reference exists the deletion is BLOCKED and
// nothing is removed. Historical attendance_records snapshots are never
// deleted or rewritten (their presence alone blocks deletion). Deactivate
// (status INACTIVE via updateTrade/updateBatch) remains the separate,
// reversible action for referenced trades/batches.

async function countReferences(collection, field, value) {
  const snap = await adminDb.collection(collection).where(field, "==", value).count().get();
  return snap.data().count;
}

const TRADE_REFERENCE_LABELS = [
  ["batches", "batch record(s)"],
  ["students", "student(s)"],
  ["teachers", "teacher(s)"],
  ["teacher_assignments", "teacher assignment(s)"],
  ["student_addition_requests", "student addition request(s)"],
  ["attendance_records", "historical attendance record(s)"],
];

const BATCH_REFERENCE_LABELS = [
  ["students", "student(s)"],
  ["teachers", "teacher(s)"],
  ["teacher_assignments", "teacher assignment(s)"],
  ["student_addition_requests", "student addition request(s)"],
  ["attendance_records", "historical attendance record(s)"],
];

function collectBlockers(referenceCounts, labels) {
  const counts = referenceCounts || {};
  return labels
    .map(([collection, label]) => ({ collection, label, count: Number(counts[collection]) || 0 }))
    .filter((b) => b.count > 0);
}

async function planTradePermanentDeletion(input) {
  if (!input.tradeExists) {
    throw new HttpError("not-found", "Trade not found.");
  }
  const tradeCode = String(input.tradeCode || "").trim().toUpperCase();
  const expected = String(input.expectedTradeCode || "").trim().toUpperCase();
  if (!expected) {
    throw new HttpError("invalid-argument", "Trade code confirmation is required; deletion refused.");
  }
  if (expected !== tradeCode) {
    throw new HttpError("invalid-argument", "Trade code does not match the trade record; deletion refused.");
  }

  // Gather students with this tradeId so we can plan cascade deletion.
  // We also capture phone numbers and loginIds for later cleanup.
  const studentsSnap = await adminDb.collection("Students").where("tradeId", "==", tradeCode).get();
  const studentDocs = studentsSnap.docs.map((doc) => doc.data() || {});
  const studentUids = [];
  const phoneNumbers = [];
  const loginIds = [];

  // Declare collectionsToDelete before the loop
  const collectionsToDelete = new Set(["trades"]);

  for (const sd of studentDocs) {
    const studentAuthUid = studentAuthUidFromDoc(sd, sd.uid || sd.id);
    studentUids.push(studentAuthUid);
    // Capture phone number if present (release before Auth deletion)
    const ph = sd.phone || "";
    if (ph) phoneNumbers.push(ph);
    // Capture loginId if present (delete from registry later)
    const li = sd.loginId || "";
    if (li) loginIds.push(li);
    // Students collection doc
    collectionsToDelete.add("students");
  }

  // Plan: collect all collections that will be affected by cascade deletion.
  // Students collection doc
  collectionsToDelete.add("students");
  // Login ID registry entries for these students
  collectionsToDelete.add("login_id_registry");
  // Attendance records for these students
  collectionsToDelete.add("attendance_records");
  // Teacher assignments for this trade (deterministic ID: trade_{teacherUid}_{tradeCode})
  collectionsToDelete.add("teacher_assignments");
  // Student addition requests referencing this trade
  collectionsToDelete.add("student_addition_requests");

  return {
    collectionsToDelete: Array.from(collectionsToDelete),
    tradeId: tradeCode,
    studentCount: studentDocs.length,
    studentUids,
    phoneNumbers,
    loginIds,
  };
}

function planBatchPermanentDeletion(input) {
  if (!input.batchExists) {
    throw new HttpError("not-found", "Batch not found.");
  }
  const batchId = String(input.batchId || "").trim();
  const expected = String(input.expectedBatchId || "").trim();
  if (!expected) {
    throw new HttpError("invalid-argument", "Batch ID confirmation is required; deletion refused.");
  }
  if (expected !== batchId) {
    throw new HttpError("invalid-argument", "Batch ID does not match the batch record; deletion refused.");
  }
  const blockers = collectBlockers(input.referenceCounts, BATCH_REFERENCE_LABELS);
  if (blockers.length > 0) {
    const summary = blockers.map((b) => `${b.count} ${b.label}`).join(", ");
    throw new HttpError(
      "failed-precondition",
      `Batch ${batchId} cannot be permanently deleted because it is still referenced by ${summary}. ` +
        "Deactivate the batch instead. Historical attendance records are never deleted.",
    );
  }
  return { collectionsToDelete: ["batches"], batchId, blockers: [] };
}

async function permanentDeleteTrade(ctx) {
  const caller = await ctx.requireAdmin();
  const data = ctx.data || {};
  const rawTradeId = data.tradeId || data.code;
  if (!isNonEmptyString(rawTradeId)) {
    throw new HttpError("invalid-argument", "Trade ID is required.");
  }
  const normalizedTradeId = rawTradeId.trim().toUpperCase();
  const tradeRef = adminDb.collection("Trades").doc(normalizedTradeId);
  const tradeDoc = await tradeRef.get();
  const tradeData = tradeDoc.exists ? tradeDoc.data() || {} : {};

  const referenceCounts = {};
  if (tradeDoc.exists) {
    const entries = await Promise.all(
      TRADE_REFERENCE_LABELS.map(async ([collection]) => [
        collection,
        await countReferences(collection, "tradeId", normalizedTradeId),
      ]),
    );
    for (const [collection, count] of entries) referenceCounts[collection] = count;
  }

  const plan = await planTradePermanentDeletion({
    tradeExists: tradeDoc.exists,
    tradeCode: tradeData.code || normalizedTradeId,
    expectedTradeCode: data.expectedTradeCode,
  });

  const batch = adminDb.batch();

  // --- Phase 1: Release phone number reservations BEFORE we delete student docs ---
  for (const phone of plan.phoneNumbers) {
    try {
      await releasePhoneNumber(phone, caller.uid);
    } catch (err) {
      console.error(`Failed to release phone ${phone} during trade deletion:`, err);
    }
  }

  // --- Phase 2: Delete login_id_registry entries for these students ---
  for (const loginId of plan.loginIds) {
    const regRef = registryRef(loginId);
    batch.delete(regRef);
  }

  // --- Phase 3: Delete Firebase Auth accounts for each student in this trade ---
  for (const uid of plan.studentUids) {
    try {
      await adminAuth.deleteUser(uid);
    } catch (err) {
      // Auth user-not-found is tolerated (idempotent); other failures are logged.
      console.error(`Failed to delete Auth user ${uid} during trade deletion:`, err);
    }
  }

  // --- Phase 4: Delete student documents from Students collection ---
  for (const uid of plan.studentUids) {
    const studentRef = adminDb.collection("Students").doc(uid);
    batch.delete(studentRef);
  }

  // --- Phase 5: Delete attendance_records for all students in this trade ---
  // New schema: where studentId == uid
  for (const studentUid of plan.studentUids) {
    // New schema: where studentId == uid
    const attendanceSnap = await adminDb
      .collection("attendance_records")
      .where("studentId", "==", studentUid)
      .get();
    for (const adoc of attendanceSnap.docs) {
      batch.delete(adoc.ref);
    }
    // Legacy schema: where studentUid == uid
    const attendanceSnap2 = await adminDb
      .collection("attendance_records")
      .where("studentUid", "==", studentUid)
      .get();
    for (const adoc of attendanceSnap2.docs) {
      batch.delete(adoc.ref);
    }
  }

  // --- Phase 6: Delete teacher_assignments for this trade ---
  const assignmentSnap = await adminDb.collection("teacher_assignments").get();
  for (const adoc of assignmentSnap.docs) {
    const assignmentData = adoc.data() || {};
    if (assignmentData.tradeId && assignmentData.tradeId.trim().toUpperCase() === normalizedTradeId) {
      // Delete the assignment doc
      batch.delete(adoc.ref);
      // Also update the teacher profile to clear the tradeId
      const teacherRef = adminDb.collection("Teachers").doc(assignmentData.teacherUid);
      const teacherDoc = await teacherRef.get();
      if (teacherDoc.exists) {
        batch.update(teacherRef, { tradeId: "" });
      }
    }
  }

  // --- Phase 7: Delete student_addition_requests referencing this trade ---
  const requestSnap = await adminDb.collection("student_addition_requests").where("tradeId", "==", normalizedTradeId).get();
  for (const doc of requestSnap.docs) {
    batch.delete(doc.ref);
  }

  // --- Phase 8: Delete the trade document itself ---
  batch.delete(tradeRef);

  // --- Phase 9: Commit the batch ---
  try {
    await batch.commit();
  } catch (err) {
    console.error("Batch commit error during trade deletion:", err);
    throw new HttpError("internal", "Failed to permanently delete trade due to a batch error.");
  }

  // --- Phase 10: Log audit ---
  await logAudit({
    actorUid: caller.uid,
    targetUid: plan.tradeId,
    action: AuditAction.TRADE_DELETED,
    details: {
      tradeId: plan.tradeId,
      tradeCode: tradeData.code || plan.tradeId,
      name: tradeData.name || null,
      status: tradeData.status || null,
      studentCount: plan.studentCount,
      deletedBy: caller.uid,
    },
  });

  return {
    tradeId: plan.tradeId,
    code: tradeData.code || plan.tradeId,
    name: tradeData.name || "",
    deleted: true,
    notice: `Trade permanently deleted. ${plan.studentCount} student(s) and associated records cascaded deleted.`,
  };
}

async function permanentDeleteBatch(ctx) {
  const caller = await ctx.requireAdmin();
  const data = ctx.data || {};
  if (!isNonEmptyString(data.batchId)) {
    throw new HttpError("invalid-argument", "Batch ID is required.");
  }
  const normalizedBatchId = data.batchId.trim();
  const batchRef = adminDb.collection("batches").doc(normalizedBatchId);
  const batchDoc = await batchRef.get();
  const batchData = batchDoc.exists ? batchDoc.data() || {} : {};

  const referenceCounts = {};
  if (batchDoc.exists) {
    const entries = await Promise.all(
      BATCH_REFERENCE_LABELS.map(async ([collection]) => [
        collection,
        await countReferences(collection, "batchId", normalizedBatchId),
      ]),
    );
    for (const [collection, count] of entries) referenceCounts[collection] = count;
  }

  const plan = planBatchPermanentDeletion({
    batchExists: batchDoc.exists,
    batchId: normalizedBatchId,
    expectedBatchId: data.expectedBatchId,
    referenceCounts,
  });

  await batchRef.delete();

  await logAudit({
    actorUid: caller.uid,
    targetUid: plan.batchId,
    action: AuditAction.BATCH_DELETED,
    details: {
      batchId: plan.batchId,
      name: batchData.name || null,
      tradeId: batchData.tradeId || null,
      academicYear: batchData.academicYear || null,
      status: batchData.status || null,
      referenceCounts,
      deletedBy: caller.uid,
    },
  });

  return {
    batchId: plan.batchId,
    name: batchData.name || "",
    deleted: true,
    notice: "Batch permanently deleted. No records referenced this batch, and no historical attendance was modified.",
  };
}

// ---------------------------------------------------------------------------
// Teacher assignments (atomic: assignment + teacher profile in one batch)
// ---------------------------------------------------------------------------

async function assignTeacherToBatch(ctx) {
  const caller = await ctx.requireAdmin();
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

  const teacherRef = adminDb.collection("Teachers").doc(normalizedTeacherUid);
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
  const caller = await ctx.requireAdmin();
  const { teacherUid, tradeId } = ctx.data || {};

  if (!teacherUid || typeof teacherUid !== "string" || teacherUid.trim().length === 0) {
    throw new HttpError("invalid-argument", "Teacher UID is required.");
  }
  if (!tradeId || typeof tradeId !== "string" || tradeId.trim().length === 0) {
    throw new HttpError("invalid-argument", "Trade ID is required.");
  }

  const normalizedTradeId = tradeId.trim().toUpperCase();
  const normalizedTeacherUid = teacherUid.trim();

  const tradeDoc = await adminDb.collection("Trades").doc(normalizedTradeId).get();
  if (!tradeDoc.exists) {
    throw new HttpError("not-found", "Trade not found.");
  }

  const teacherRef = adminDb.collection("Teachers").doc(normalizedTeacherUid);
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
  // Keep the teacher Login ID consistent with the newly assigned trade:
  // switching trade (e.g. ELEC -> AI) recalculates
  // {Trade}{DDMMYYYY}@LMIT, updates the profile/users mirror and swaps the
  // login_id_registry entry in the same batch, so the existing password
  // keeps working with the new Login ID and the Excel credential export
  // shows the current credentials. Throws already-exists on collision
  // before anything is written.
  const currentTeacher = teacherDoc.data() || {};
  const loginPlan = await planTeacherLoginIdChange(
    normalizedTeacherUid,
    currentTeacher,
    normalizedTradeId,
    currentTeacher.joiningDate,
  );
  try {
    const batch = adminDb.batch();
    batch.create(assignmentRef, {
      teacherUid: normalizedTeacherUid,
      tradeId: normalizedTradeId,
      createdAt: now,
    });
    const profileUpdate = { tradeId: normalizedTradeId, updatedAt: now };
    if (loginPlan.nextLoginId) profileUpdate.loginId = loginPlan.nextLoginId;
    batch.update(teacherRef, profileUpdate);
    if (loginPlan.nextLoginId) {
      const newRegRef = registryRef(loginPlan.nextLoginId);
      if (newRegRef) {
        batch.set(
          newRegRef,
          { role: "TEACHER", accountUid: normalizedTeacherUid, createdAt: now, updatedAt: now },
          { merge: true },
        );
      }
      if (loginPlan.previousLoginId) {
        const oldRegRef = registryRef(loginPlan.previousLoginId);
        if (oldRegRef) {
          const oldRegSnap = await oldRegRef.get();
          if (oldRegSnap.exists && (oldRegSnap.data() || {}).accountUid === normalizedTeacherUid) {
            batch.delete(oldRegRef);
          }
        }
      }
    }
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
    loginId: loginPlan.nextLoginId || currentTeacher.loginId || null,
    notice: "Teacher assigned to trade successfully.",
  };
}

async function removeTeacherAssignment(ctx) {
  const caller = await ctx.requireAdmin();
  const { teacherUid, tradeId, batchId } = ctx.data || {};

  if (!teacherUid || typeof teacherUid !== "string" || teacherUid.trim().length === 0) {
    throw new HttpError("invalid-argument", "Teacher UID is required.");
  }

  const normalizedTeacherUid = teacherUid.trim();
  const teacherRef = adminDb.collection("Teachers").doc(normalizedTeacherUid);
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
// Principal provisioning (ADMIN only) and credential exports
// ---------------------------------------------------------------------------

// Custom Principal Login IDs are chosen by the Admin at creation time
// (never auto-generated sequentially). Normalized to upper-case like every
// other Login ID, must end with @LMIT, and predictable sequential forms
// (PRINCIPAL001@LMIT, ...) are rejected so IDs stay strong/distinctive.
function normalizeCustomPrincipalLoginId(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new HttpError(
      "invalid-argument",
      "Login ID is required. Enter a custom Login ID (for example HEADLMIT2026@LMIT).",
    );
  }
  const normalized = value.trim().toUpperCase();
  if (/^PRINCIPAL\d{3}@LMIT$/.test(normalized)) {
    throw new HttpError(
      "invalid-argument",
      "Login ID must be distinctive; predictable sequential IDs (for example PRINCIPAL001@LMIT) are not allowed.",
    );
  }
  if (!/^[A-Z0-9][A-Z0-9._-]{5,40}@LMIT$/.test(normalized)) {
    throw new HttpError(
      "invalid-argument",
      "Login ID must be 6-41 characters before @LMIT, contain only letters, numbers, dot, underscore or hyphen, and end with @LMIT.",
    );
  }
  return normalized;
}

async function provisionPrincipal(caller, row) {
  const { name, email, password, confirmPassword, status, phone, loginId: loginIdInput } = row || {};
  if (!name || typeof name !== "string" || name.trim().length === 0) {
    throw new HttpError("invalid-argument", "Name is required.");
  }
  const normalizedName = name.trim();
  const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!EMAIL_REGEX.test(normalizedEmail)) {
    throw new HttpError("invalid-argument", "A valid email is required.");
  }
  // Initial-password policy: when no password is supplied the fixed
  // initial password "principal" applies; a supplied password keeps the
  // existing >= 12 characters rule.
  let passwordForAuth;
  if (password === undefined || password === null || password === "") {
    passwordForAuth = "principal";
  } else {
    if (typeof password !== "string" || password.length < 12) {
      throw new HttpError("invalid-argument", "Password must be at least 12 characters.");
    }
    passwordForAuth = password;
  }
  if (confirmPassword !== undefined && confirmPassword !== password) {
    throw new HttpError("invalid-argument", "Passwords do not match.");
  }
  let userStatus = "ACTIVE";
  if (status !== undefined) {
    if (!isValidStatus(status)) throw invalidStatusError();
    userStatus = status;
  }
  // Phase 2: every new registration (including PRINCIPAL) requires a valid,
  // globally unique phone number.
  const principalPhone = requirePhoneNumber(phone);
  // Login ID is chosen by the Admin at creation time (custom, distinctive);
  // it is never auto-generated sequentially and never derived from the email.
  // Validated and uniqueness-checked before any Auth account is created, so
  // a duplicate/invalid ID leaves no orphan account behind.
  const principalLoginId = normalizeCustomPrincipalLoginId(loginIdInput);
  const principalRegSnap = await registryRef(principalLoginId).get();
  if (principalRegSnap.exists) {
    throw new HttpError("already-exists", `Login ID ${principalLoginId} is already in use.`);
  }
  const principalLoginClash = await adminDb
    .collection("Principals")
    .where("loginId", "==", principalLoginId)
    .limit(1)
    .get();
  if (!principalLoginClash.empty) {
    throw new HttpError("already-exists", `Login ID ${principalLoginId} is already in use.`);
  }

  let userRecord;
  try {
    userRecord = await adminAuth.createUser({
      email: normalizedEmail,
      emailVerified: false,
      displayName: normalizedName,
      password: passwordForAuth,
      disabled: userStatus !== "ACTIVE",
    });
  } catch (err) {
    if (err && typeof err === "object" && err.code === "auth/email-already-exists") {
      throw new HttpError("already-exists", `An account with email ${normalizedEmail} already exists.`);
    }
    throw new HttpError("internal", "Failed to create the Authentication account.");
  }

  let reservedPrincipalPhone = "";
  try {
    await adminAuth.setCustomUserClaims(userRecord.uid, { role: "PRINCIPAL" });
    await reservePhoneNumber(principalPhone, userRecord.uid);
    reservedPrincipalPhone = principalPhone;
    const now = new Date();
    await adminDb.collection("Principals").doc(userRecord.uid).create({
      name: normalizedName,
      email: normalizedEmail,
      loginId: principalLoginId,
      phone: principalPhone,
      status: userStatus,
      isActive: userStatus === "ACTIVE",
      mustChangePassword: true,
      createdAt: now,
      updatedAt: now,
    });
    await adminDb.collection("login_id_registry").doc(principalLoginId).create({
      role: "PRINCIPAL",
      accountUid: userRecord.uid,
      createdAt: now,
    });
  } catch (err) {
    try {
      await adminAuth.deleteUser(userRecord.uid);
    } catch {
      // Best-effort rollback; original error is re-thrown below.
    }
    if (reservedPrincipalPhone) {
      await releasePhoneNumber(reservedPrincipalPhone, userRecord.uid);
    }
    if (err instanceof HttpError) throw err;
    throw new HttpError("internal", "Failed to complete principal provisioning. The Authentication user was rolled back.");
  }

  try {
    await logAudit({
      actorUid: caller.uid,
      targetUid: userRecord.uid,
      action: AuditAction.USER_CREATED,
      details: { email: normalizedEmail, loginId: principalLoginId, role: "PRINCIPAL", createdBy: caller.uid },
    });
  } catch (err) {
    console.error("Failed to write audit log for createPrincipal.", err);
  }

  return { uid: userRecord.uid, email: normalizedEmail, name: normalizedName, loginId: principalLoginId, phone: principalPhone, status: userStatus };
}

const createPrincipal = async (ctx) => {
  const caller = await ctx.requireAdmin();
  return provisionPrincipal(caller, ctx.data || {});
};

async function listAuditLogs(ctx) {
  const caller = await ctx.requireAnyAuthenticated();
  // Audit Logs access removed for every role (audit writing via the
  // backend is unaffected; only human read access in-app is withdrawn).
  throw new HttpError("permission-denied", "Insufficient permissions for this operation.");
  const snapshot = await adminDb
    .collection("audit_logs")
    .orderBy("createdAt", "desc")
    .limit(200)
    .get();
  const logs = snapshot.docs.map((doc) => {
    const d = doc.data() || {};
    return normalizeFirestoreValue({
      id: doc.id,
      actorUid: d.actorUid || "",
      targetUid: d.targetUid || null,
      action: d.action || "",
      details: d.details || {},
      createdAt: d.createdAt || null,
    });
  });
  return { logs };
}

async function listPrincipals(ctx) {
  const caller = await ctx.requireAnyAuthenticated();
  if (caller.role !== "ADMIN" && caller.role !== "PRINCIPAL") {
    throw new HttpError("permission-denied", "Insufficient permissions for this operation.");
  }
  const snapshot = await adminDb.collection("Principals").get();
  const principals = snapshot.docs
    .map((doc) => {
      const d = doc.data() || {};
      return {
        uid: doc.id,
        name: d.name || "",
        email: d.email || "",
        loginId: d.loginId || d.email || "",
        phone: d.phone || "",
        status: typeof d.isActive === "boolean" ? (d.isActive ? "ACTIVE" : "INACTIVE") : d.status || "",
      };
    })
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return { principals };
}

async function updatePrincipal(ctx) {
  const caller = await ctx.requireAdmin();
  const { principalUid, name, status, phone, email } = ctx.data || {};
  if (!isNonEmptyString(principalUid)) {
    throw new HttpError("invalid-argument", "Principal UID is required.");
  }
  const uid = String(principalUid).trim();
  if (uid === caller.uid && status !== undefined && status !== "ACTIVE") {
    throw new HttpError("permission-denied", "You cannot deactivate your own account.");
  }
  const userRef = adminDb.collection("Principals").doc(uid);
  const userDoc = await userRef.get();
  if (!userDoc.exists) {
    throw new HttpError("not-found", "Principal not found.");
  }
  const updateData = { updatedAt: new Date() };
  if (name !== undefined) {
    if (!isNonEmptyString(name)) {
      throw new HttpError("invalid-argument", "Name must be a non-empty string.");
    }
    updateData.name = String(name).trim();
  }
  if (status !== undefined) {
    if (!isValidStatus(status)) throw invalidStatusError();
    updateData.isActive = status === "ACTIVE";
  }
  // Phase 7: ADMIN-only principal email change, synchronized Auth <->
  // Firestore with rollback on Auth failure (see updateStudent).
  let pendingPrincipalEmailChange = null;
  if (email !== undefined) {
    const normalizedEmail = normalizeEmailInput(email);
    const oldEmail = String((userDoc.data() || {}).email || "").trim();
    if (normalizedEmail !== oldEmail.toLowerCase()) {
      await assertEmailAvailable(normalizedEmail, uid);
      pendingPrincipalEmailChange = { oldEmail, newEmail: normalizedEmail };
      updateData.email = normalizedEmail;
    }
  }
  // Optional on update (existing principals may have no phone on file);
  // when supplied it must be valid and globally unique. Empty clears it.
  let reservedPrincipalPhone = null;
  if (phone !== undefined) {
    const normalizedPhone = normalizePhoneNumber(phone);
    await reservePhoneNumber(normalizedPhone, uid, (userDoc.data() || {}).phone || "");
    reservedPrincipalPhone = normalizedPhone;
    updateData.phone = normalizedPhone;
    updateData.phoneNormalized = normalizedPhone;
  }
  try {
    await userRef.update(updateData);
    if (pendingPrincipalEmailChange) {
      try {
        await changeAuthEmail(uid, pendingPrincipalEmailChange.newEmail);
      } catch (emailErr) {
        try {
          await userRef.update({ email: pendingPrincipalEmailChange.oldEmail, updatedAt: new Date() });
        } catch (rollbackErr) {
          console.error("Failed to roll back principal email in Firestore after Auth email failure.", rollbackErr);
        }
        throw emailErr;
      }
    }
  } catch (err) {
    if (reservedPrincipalPhone !== null) {
      try {
        await reservePhoneNumber((userDoc.data() || {}).phone || "", uid, reservedPrincipalPhone || "");
      } catch {
        // Best-effort index rollback; original failure is returned.
      }
    }
    throw err instanceof HttpError ? err : new HttpError("internal", "Failed to update principal.");
  }
  if (status !== undefined) {
    try {
      await adminAuth.updateUser(uid, { disabled: status !== "ACTIVE" });
    } catch (err) {
      console.error("Failed to update Auth disabled state for principal status change.", err);
    }
  }
  try {
    await logAudit({
      actorUid: caller.uid,
      targetUid: uid,
      action: AuditAction.USER_STATUS_CHANGED,
      details: { principalUid: uid, updatedFields: Object.keys(updateData).filter((k) => k !== "updatedAt") },
    });
  } catch (err) {
    console.error("Failed to write audit log for updatePrincipal.", err);
  }
  const updated = (await userRef.get()).data() || {};
  return { uid, name: updated.name || "", email: updated.email || "", phone: updated.phone || "", status: statusFromProfile(updated) };
}

// Phase 7: permanent Principal deletion (ADMIN only). Pure plan decides
// what may be deleted; the handler verifies role/self/last-principal and
// confirmation. Historical records that merely reference a principal as
// decider/creator (holiday/student-addition decisions, audit_logs) are
// preserved untouched and counted only for the audit trail — they never
// block deletion. The sole hard blockers are: deleting yourself, deleting
// the last remaining Principal (pending approvals would have no decider),
// and a mismatched confirmation identifier.
function planPrincipalPermanentDeletion(input) {
  const expected = String(input.expectedLoginId || "").trim();
  if (!expected) {
    throw new HttpError("invalid-argument", "Login ID confirmation is required; deletion refused.");
  }
  if (input.isSelf) {
    throw new HttpError("permission-denied", "You cannot delete your own account.");
  }
  if (!input.principalExists) {
    throw new HttpError("not-found", "Principal not found.");
  }
  if (input.isLastPrincipal) {
    throw new HttpError(
      "failed-precondition",
      "Cannot delete the last Principal account. Create another Principal first.",
    );
  }
  const snapshotLogin = input.loginId ? String(input.loginId).trim() : null;
  const fallbacks = (input.fallbackIdentifiers || [])
    .map((v) => String(v || "").trim())
    .filter(Boolean);
  const expectedLower = expected.toLowerCase();
  const matches = (v) => String(v || "").trim().toLowerCase() === expectedLower;
  if (snapshotLogin) {
    if (!matches(snapshotLogin) && !fallbacks.some(matches)) {
      throw new HttpError(
        "invalid-argument",
        "Login ID does not match the principal record; deletion refused.",
      );
    }
  } else if (!fallbacks.some(matches)) {
    throw new HttpError(
      "invalid-argument",
      "Principal Login ID is missing on the record and confirmation does not match another identifier; deletion refused.",
    );
  }
  return { collectionsToDelete: ["users"], loginId: snapshotLogin, blockers: [] };
}

const PRINCIPAL_REFERENCE_LABELS = [
  ["holiday_requests", "decidedBy", "holiday request decision(s)"],
  ["student_addition_requests", "decidedBy", "student addition decision(s)"],
  ["student_addition_requests", "createdBy", "student addition request(s)"],
];

async function permanentDeletePrincipal(ctx) {
  const caller = await ctx.requireAdmin();
  const { principalUid, loginId: expectedLoginId } = ctx.data || {};
  if (!isNonEmptyString(principalUid)) {
    throw new HttpError("invalid-argument", "Principal UID is required.");
  }
  const uid = String(principalUid).trim();
  if (uid === caller.uid) {
    throw new HttpError("permission-denied", "You cannot delete your own account.");
  }
  const userRef = adminDb.collection("Principals").doc(uid);
  const userDoc = await userRef.get();
  const snapshot = (userDoc.exists && userDoc.data()) || {};
  const principalExists = Boolean(userDoc.exists);
  if (userDoc.exists && !principalExists) {
    throw new HttpError("not-found", "Principal not found.");
  }

  let isLastPrincipal = false;
  if (principalExists) {
    const principalsSnap = await adminDb.collection("Principals").limit(5).get();
    isLastPrincipal = principalsSnap.size <= 1;
  }

  const referenceCounts = {};
  if (principalExists) {
    for (const [collection, field, label] of PRINCIPAL_REFERENCE_LABELS) {
      referenceCounts[label] = await countReferences(collection, field, uid);
    }
  }

  const plan = planPrincipalPermanentDeletion({
    principalExists,
    isSelf: uid === caller.uid,
    isLastPrincipal,
    loginId: snapshot.loginId || null,
    expectedLoginId,
    fallbackIdentifiers: [snapshot.email],
  });

  const batch = adminDb.batch();
  if (plan.collectionsToDelete.includes("users")) { batch.delete(userRef); const rr = registryRef(snapshot.loginId || snapshot.email); if (rr) batch.delete(rr); }
  if (plan.collectionsToDelete.length > 0) await batch.commit();

  let authAlreadyGone = false;
  try {
    const removed = await removeStudentAuthUser(adminAuth, uid);
    authAlreadyGone = removed.alreadyGone;
  } catch (err) {
    await logAudit({
      actorUid: caller.uid,
      targetUid: uid,
      action: AuditAction.USER_DELETED,
      details: {
        principalUid: uid,
        role: "PRINCIPAL",
        loginId: plan.loginId,
        partialFailure: "AUTH_DELETE_FAILED",
        deletedBy: caller.uid,
      },
    });
    throw new HttpError(
      "internal",
      `Principal record was deleted but the login account could not be removed (uid ${uid}). Retry the deletion to reconcile.`,
    );
  }

  // Release the phone reservation only after the account is gone
  // (owner-checked; never touches another user's entry).
  if (snapshot.phone) {
    await releasePhoneNumber(snapshot.phone, uid);
  }

  await logAudit({
    actorUid: caller.uid,
    targetUid: uid,
    action: AuditAction.USER_DELETED,
    details: {
      principalUid: uid,
      role: "PRINCIPAL",
      loginId: plan.loginId,
      name: snapshot.name || null,
      referenceCounts,
      authAlreadyGone,
      deletedBy: caller.uid,
    },
  });

  return {
    uid,
    loginId: plan.loginId,
    deleted: true,
    authAlreadyGone,
    notice: "Principal permanently deleted. Historical approval and audit records were preserved.",
  };
}

// ---------------------------------------------------------------------------
// ADMIN password reset via email OTP (the only permitted ADMIN password
// change). Flow: request an OTP by email (requestAdminPasswordReset) ->
// verify the OTP (verifyAdminPasswordResetOtp, single-use, expiring) ->
// set a new password (completeAdminPasswordReset).
// TEACHER and STUDENT passwords are never resettable here (their initial
// passwords come from the fixed creation policies), and no other
// password-change endpoint exists.
// ---------------------------------------------------------------------------

const ADMIN_PASSWORD_RESET_COLLECTION = "adminPasswordResetOtps";
const ADMIN_PASSWORD_RESET_OTP_TTL_MS = 10 * 60 * 1000; // OTP valid for 10 minutes
const ADMIN_PASSWORD_RESET_SESSION_TTL_MS = 5 * 60 * 1000; // reset session valid for 5 minutes
const ADMIN_PASSWORD_RESET_MIN_PASSWORD_LENGTH = 12;

function hashAdminResetOtp(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

function generateAdminResetOtp() {
  return String(randomInt(100000, 1000000));
}

function assertOtpHashMatches(providedHash, expectedHash) {
  const a = Buffer.from(String(providedHash || ""));
  const b = Buffer.from(String(expectedHash || ""));
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

async function findAdminProfileByEmail(normalizedEmail) {
  const found = await findProfilesByField("email", normalizedEmail);
  return found.find((entry) => entry.data && String(entry.data.role || "").toUpperCase() === "ADMIN") || null;
}

async function findLatestResetDoc(normalizedEmail) {
  const snap = await adminDb
    .collection(ADMIN_PASSWORD_RESET_COLLECTION)
    .where("email", "==", normalizedEmail)
    .get();
  let latest = null;
  for (const doc of snap.docs) {
    if (!latest || (doc.data().createdAt || 0) > (latest.data().createdAt || 0)) latest = doc;
  }
  return latest;
}

// Admin OTP email delivery uses the Resend HTTPS API (SMTP ports are blocked
// on Render Free). The API key comes only from RESEND_API_KEY; the testing
// sender onboarding@resend.dev is used until a verified domain is configured.
const ADMIN_OTP_RESEND_ENDPOINT = "https://api.resend.com/emails";
const ADMIN_OTP_FROM_EMAIL = "onboarding@resend.dev";
const ADMIN_OTP_RESEND_TIMEOUT_MS = 15 * 1000;

async function sendAdminResetOtpEmail(to, otp) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    throw new HttpError("internal", "Email service is not configured (RESEND_API_KEY is missing).");
  }

  let response;
  try {
    response = await fetch(ADMIN_OTP_RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: ADMIN_OTP_FROM_EMAIL,
        to: [to],
        subject: "ITI Attendance System - Admin password reset code",
        text: "Your one-time password (OTP) is " + otp + ". It expires in 10 minutes. If you did not request a password reset, ignore this email.",
      }),
      signal: AbortSignal.timeout(ADMIN_OTP_RESEND_TIMEOUT_MS),
    });
  } catch {
    // Do not log the underlying error (may include request details); never
    // expose the API key or OTP.
    throw new HttpError("internal", "Could not reach the email service. Please try again later.");
  }

  // Resend reports failures via HTTP status; a thrown exception alone is not
  // sufficient evidence of delivery.
  if (!response.ok) {
    throw new HttpError(
      "internal",
      "Email service rejected the message (HTTP " + response.status + "). Please try again later.",
    );
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new HttpError("internal", "Email service returned an invalid response. Please try again later.");
  }
  if (!payload || typeof payload.id !== "string" || !payload.id) {
    throw new HttpError("internal", "Email service did not confirm the message. Please try again later.");
  }
}

async function requestAdminPasswordReset(ctx) {
  const { email } = ctx.data || {};
  const normalizedEmail = normalizeEmailInput(email);
  const found = await findAdminProfileByEmail(normalizedEmail);
  if (!found) {
    throw new HttpError("not-found", "No admin account found for that email.");
  }
  const profileData = found.data || {};
  if (statusFromProfile(profileData) !== "ACTIVE") {
    throw new HttpError("failed-precondition", "Admin account is not active.");
  }
  const otp = generateAdminResetOtp();
  const docRef = adminDb.collection(ADMIN_PASSWORD_RESET_COLLECTION).doc();
  await docRef.set({
    email: normalizedEmail,
    uid: String(profileData.uid || found.id),
    otpHash: hashAdminResetOtp(otp),
    expiresAt: Date.now() + ADMIN_PASSWORD_RESET_OTP_TTL_MS,
    used: false,
    kind: "otp",
    createdAt: Date.now(),
  });
  try {
    await sendAdminResetOtpEmail(normalizedEmail, otp);
  } catch (err) {
    // Never leave a stored OTP behind if delivery failed.
    await docRef.delete().catch(() => {});
    throw err;
  }
  return { status: "sent", email: normalizedEmail };
}

async function verifyAdminPasswordResetOtp(ctx) {
  const { email, otp } = ctx.data || {};
  const normalizedEmail = normalizeEmailInput(email);
  if (!isNonEmptyString(otp)) {
    throw new HttpError("invalid-argument", "OTP is required.");
  }
  const latest = await findLatestResetDoc(normalizedEmail);
  if (!latest) {
    throw new HttpError("not-found", "No password reset request found for that email.");
  }
  const data = latest.data() || {};
  if (data.kind !== "otp") {
    throw new HttpError("not-found", "No password reset request found for that email.");
  }
  if (data.used) {
    throw new HttpError("invalid-argument", "This OTP has already been used.");
  }
  if (Date.now() > data.expiresAt) {
    await latest.ref.delete().catch(() => {});
    throw new HttpError("invalid-argument", "This OTP has expired.");
  }
  if (!assertOtpHashMatches(hashAdminResetOtp(String(otp).trim()), data.otpHash)) {
    throw new HttpError("invalid-argument", "Incorrect OTP.");
  }
  // Single-use: mark the OTP as used, then create a one-time reset session.
  await adminDb
    .collection(ADMIN_PASSWORD_RESET_COLLECTION)
    .doc(latest.id)
    .update({ used: true });
  const sessionRef = adminDb.collection(ADMIN_PASSWORD_RESET_COLLECTION).doc();
  await sessionRef.set({
    email: normalizedEmail,
    uid: String(data.uid || ""),
    kind: "session",
    expiresAt: Date.now() + ADMIN_PASSWORD_RESET_SESSION_TTL_MS,
    consumed: false,
    createdAt: Date.now(),
  });
  return { verified: true };
}

async function completeAdminPasswordReset(ctx) {
  const { email, newPassword, confirmNewPassword } = ctx.data || {};
  const normalizedEmail = normalizeEmailInput(email);
  if (!newPassword || typeof newPassword !== "string" || newPassword.length < ADMIN_PASSWORD_RESET_MIN_PASSWORD_LENGTH) {
    throw new HttpError(
      "invalid-argument",
      "New password must be at least " + ADMIN_PASSWORD_RESET_MIN_PASSWORD_LENGTH + " characters.",
    );
  }
  if (typeof confirmNewPassword !== "string" || confirmNewPassword !== newPassword) {
    throw new HttpError("invalid-argument", "New passwords do not match.");
  }
  const latest = await findLatestResetDoc(normalizedEmail);
  if (!latest) {
    throw new HttpError("not-found", "No verified password reset request for that email.");
  }
  const data = latest.data() || {};
  if (data.kind !== "session") {
    throw new HttpError("not-found", "No verified password reset request for that email.");
  }
  if (Date.now() > data.expiresAt) {
    await latest.ref.delete().catch(() => {});
    throw new HttpError("invalid-argument", "Password reset session has expired.");
  }
  const uid = String(data.uid || "");
  if (!uid) {
    throw new HttpError("not-found", "No verified password reset request for that email.");
  }
  // Consume the session first (single-use), then update the password.
  await latest.ref.delete().catch(() => {});
  const foundProfile = await findProfile(adminDb, uid);
  if (!foundProfile || String(foundProfile.role || "").toUpperCase() !== "ADMIN") {
    throw new HttpError("not-found", "Password reset request is no longer valid.");
  }
  if (statusFromProfile(foundProfile.data) !== "ACTIVE") {
    throw new HttpError("failed-precondition", "Admin account is not active.");
  }
  await adminAuth.updateUser(uid, { password: newPassword });
  try {
    await logAudit({
      actorUid: null,
      targetUid: uid,
      action: AuditAction.PASSWORD_RESET_ADMIN,
      details: { targetUid: uid, method: "email-otp" },
    });
  } catch (err) {
    console.error("Failed to write audit log for completeAdminPasswordReset.", err);
  }
  return { ok: true, uid };
}

// ---------------------------------------------------------------------------
// Database live view (read-only inspection; ADMIN/PRINCIPAL only, enforced
// here on the backend — TEACHER/STUDENT callers are denied regardless of
// UI navigation). Rows are built from explicit field allowlists: no
// passwords, tokens, hashes, device secrets or other internal metadata
// ever leave the server through these endpoints.
// ---------------------------------------------------------------------------

function databaseStudentRow(id, data) {
  const d = data || {};
  return {
    id,
    uid: d.uid || id,
    name: d.name || "",
    studentUniqueId: isValidStudentUniqueId(d.studentUniqueId) ? d.studentUniqueId : null,
    rollNumber: d.rollNumber || "",
    loginId: d.loginId || null,
    tradeId: d.tradeId || "",
    batchId: d.batchId || "",
    status: d.status || "",
    email: d.email || "",
    phone: d.phone || "",
    deviceUserId: d.deviceUserId || null,
  };
}

function databaseTeacherRow(id, data) {
  const d = data || {};
  return {
    id,
    uid: d.uid || id,
    teacherId: d.teacherId || null,
    joiningYear: d.joiningYear || null,
    loginId: d.loginId || null,
    name: d.name || "",
    email: d.email || "",
    phone: d.phone || "",
    tradeId: d.tradeId || "",
    batchId: d.batchId || "",
    status: d.status || "",
  };
}

function databaseTradeRow(id, data) {
  const d = data || {};
  return {
    id,
    code: d.code || id,
    name: d.name || "",
    fullName: d.fullName || "",
    level: d.level || "",
    capacity: d.capacity ?? null,
    status: d.status || "",
  };
}

function databaseBatchRow(id, data) {
  const d = data || {};
  return {
    id,
    name: d.name || "",
    tradeId: d.tradeId || "",
    academicYear: d.academicYear || "",
    status: d.status || "",
  };
}

function databaseAttendanceRow(id, data) {
  const d = data || {};
  return {
    id,
    studentUid: d.studentUid || "",
    studentName: d.studentName || "",
    rollNumber: d.rollNumber || "",
    tradeId: d.tradeId || "",
    batchId: d.batchId || "",
    date: d.date || "",
    status: d.status || "",
    checkInTime: d.checkInTime ?? null,
    checkOutTime: d.checkOutTime ?? null,
    source: d.source || "",
  };
}

function databaseAuditRow(id, data) {
  const d = data || {};
  let detailsText = "";
  if (d.details !== undefined && d.details !== null) {
    detailsText = typeof d.details === "string" ? d.details : JSON.stringify(d.details);
    if (detailsText.length > 300) detailsText = `${detailsText.slice(0, 300)}…`;
  }
  return {
    id,
    actorUid: d.actorUid || "",
    targetUid: d.targetUid || null,
    action: d.action || "",
    details: detailsText,
    createdAt: normalizeFirestoreValue(d.createdAt ?? null),
  };
}

// Device registrations: NEVER expose deviceKeyHash (or any key material).
function databaseDeviceRow(id, data) {
  const d = data || {};
  return {
    id,
    name: d.name || "",
    purpose: d.purpose || d.type || "",
    isActive: d.isActive === true,
    location: d.location || "",
  };
}

const DATABASE_ROW_BUILDERS = {
  students: databaseStudentRow,
  teachers: databaseTeacherRow,
  trades: databaseTradeRow,
  batches: databaseBatchRow,
  attendance_records: databaseAttendanceRow,
  audit_logs: databaseAuditRow,
  device_registrations: databaseDeviceRow,
};

const DATABASE_SCAN_CAP = 2000;

function requireDatabaseAccess(caller) {
  // Database Live View is removed for every role (ADMIN and PRINCIPAL
  // access both withdrawn); the handlers remain registered and deny all.
  throw new HttpError("permission-denied", "Insufficient permissions for this operation.");
}

async function getDatabaseOverview(ctx) {
  const caller = await ctx.requireAnyAuthenticated();
  requireDatabaseAccess(caller);
  const countOf = async (collection, ...wheres) => {
    let q = adminDb.collection(collection);
    for (const [field, op, value] of wheres) q = q.where(field, op, value);
    const snap = await q.count().get();
    return snap.data().count;
  };
  const [
    students, teachers, trades, batches, attendanceRecords, auditLogs,
    usersActive, usersInactive, studentsActive, studentsInactive, teachersActive, teachersInactive,
  ] = await Promise.all([
    countOf("Students"), countOf("Teachers"), countOf("Trades"), countOf("batches"),
    countOf("attendance_records"), countOf("audit_logs"),
    (async () => { let t=0; for (const c of ALL_PROFILE_COLLECTIONS) t += await countOf(c, ["isActive","==",true]); return t; })(),
    (async () => { let t=0; for (const c of ALL_PROFILE_COLLECTIONS) t += await countOf(c, ["isActive","==",false]); return t; })(),
    countOf("Students", ["isActive", "==", true]),
    countOf("Students", ["isActive", "==", false]),
    countOf("Teachers", ["isActive", "==", true]),
    countOf("Teachers", ["isActive", "==", false]),
  ]);
  const latest = await adminDb
    .collection("audit_logs")
    .orderBy("createdAt", "desc")
    .limit(5)
    .get();
  return {
    students, teachers, trades, batches, attendanceRecords, auditLogs,
    usersActive, usersInactive,
    studentsActive, studentsInactive,
    teachersActive, teachersInactive,
    latestActivity: latest.docs.map((doc) => databaseAuditRow(doc.id, doc.data() || {})),
  };
}

async function listDatabaseRecords(ctx) {
  const caller = await ctx.requireAnyAuthenticated();
  requireDatabaseAccess(caller);
  const data = ctx.data || {};
  const collectionName = String(data.collection || "").trim();
  if (!Object.prototype.hasOwnProperty.call(DATABASE_ROW_BUILDERS, collectionName)) {
    throw new HttpError(
      "invalid-argument",
      `collection must be one of: ${Object.keys(DATABASE_ROW_BUILDERS).join(", ")}.`,
    );
  }
  const page = Number.isInteger(Number(data.page)) && Number(data.page) > 0 ? Number(data.page) : 1;
  const requestedSize = Number(data.pageSize);
  const pageSize = Number.isInteger(requestedSize) && requestedSize > 0
    ? Math.min(requestedSize, 100)
    : 20;
  const tradeId = typeof data.tradeId === "string" ? data.tradeId.trim() : "";
  const batchId = typeof data.batchId === "string" ? data.batchId.trim() : "";
  const status = typeof data.status === "string" ? data.status.trim().toUpperCase() : "";
  const date = typeof data.date === "string" ? data.date.trim() : "";
  const rollNumber = typeof data.rollNumber === "string" ? data.rollNumber.trim().toUpperCase() : "";
  const search = typeof data.search === "string" ? data.search.trim().toLowerCase() : "";
  if (date && !isValidDateString(date)) {
    throw new HttpError("invalid-argument", "date must be a valid YYYY-MM-DD date.");
  }
  if (status && collectionName === "attendance_records" && !ATTENDANCE_STATUSES.includes(status)) {
    throw new HttpError("invalid-argument", `Status must be one of: ${ATTENDANCE_STATUSES.join(", ")}.`);
  }
  if (status && collectionName !== "attendance_records" && !isValidStatus(status)) {
    throw invalidStatusError();
  }

  let docs;
  let truncated = false;
  if (collectionName === "attendance_records" && rollNumber) {
    // Resolve the roll filter to student UIDs first (prefix match), then
    // query attendance per UID chunk so the scan cap is never consumed by
    // other students' records.
    const studentSnap = await adminDb
      .collection("Students")
      .where("rollNumber", ">=", rollNumber)
      .where("rollNumber", "<=", `${rollNumber}\uf8ff`)
      .limit(25)
      .get();
    const uids = studentSnap.docs.map((d) => d.id);
    const merged = [];
    for (let i = 0; i < uids.length; i += 10) {
      let q = adminDb.collection("attendance_records").where("studentId", "in", uids.slice(i, i + 10));
      if (date) q = q.where("date", "==", date);
      if (tradeId) q = q.where("tradeId", "==", tradeId);
      if (batchId) q = q.where("batchId", "==", batchId);
      if (status) q = q.where("status", "==", status);
      const snap = await q.get();
      merged.push(...snap.docs);
    }
    if (uids.length === 0) {
      // No current Student Master record matches (e.g. the student was
      // permanently deleted): fall back to the rollNumber snapshot stored
      // on historical attendance records so preserved history stays
      // findable by roll.
      let q = adminDb
        .collection("attendance_records")
        .where("rollNumber", ">=", rollNumber)
        .where("rollNumber", "<=", `${rollNumber}\uf8ff`);
      if (date) q = q.where("date", "==", date);
      if (tradeId) q = q.where("tradeId", "==", tradeId);
      if (batchId) q = q.where("batchId", "==", batchId);
      if (status) q = q.where("status", "==", status);
      const snap = await q.limit(DATABASE_SCAN_CAP).get();
      docs = snap.docs;
      truncated = snap.size >= DATABASE_SCAN_CAP;
    } else {
      docs = merged;
    }
  } else {
    let q = adminDb.collection(collectionName);
    if (collectionName === "students" || collectionName === "teachers" || collectionName === "batches") {
      if (tradeId) q = q.where("tradeId", "==", tradeId);
      if (batchId && collectionName !== "batches") q = q.where("batchId", "==", batchId);
      if (status) q = q.where("status", "==", status);
    } else if (collectionName === "trades") {
      if (status) q = q.where("status", "==", status);
    } else if (collectionName === "attendance_records") {
      if (date) q = q.where("date", "==", date);
      if (tradeId) q = q.where("tradeId", "==", tradeId);
      if (batchId) q = q.where("batchId", "==", batchId);
      if (status) q = q.where("status", "==", status);
      q = q.orderBy("date", "desc");
    } else if (collectionName === "audit_logs") {
      q = q.orderBy("createdAt", "desc");
    }
    const snap = await q.limit(DATABASE_SCAN_CAP).get();
    docs = snap.docs;
    truncated = snap.size >= DATABASE_SCAN_CAP;
  }

  const buildRow = DATABASE_ROW_BUILDERS[collectionName];
  let rows = docs.map((doc) => buildRow(doc.id, doc.data() || {}));

  if (search) {
    const haystacks = {
      students: (r) => [r.name, r.rollNumber, r.loginId, r.email],
      teachers: (r) => [r.name, r.loginId, r.email, r.teacherId],
      trades: (r) => [r.code, r.name, r.fullName],
      batches: (r) => [r.name, r.tradeId],
      attendance_records: (r) => [r.studentName, r.rollNumber, r.studentUid],
      audit_logs: (r) => [r.action, r.actorUid, r.details],
      device_registrations: (r) => [r.id, r.name, r.purpose, r.location],
    };
    const pick = haystacks[collectionName];
    rows = rows.filter((r) => pick(r).some((v) => String(v || "").toLowerCase().includes(search)));
  }

  const byText = (a, b, key) =>
    String(a[key] || "").localeCompare(String(b[key] || ""), undefined, { numeric: true });
  if (collectionName === "students") rows.sort((a, b) => byText(a, b, "rollNumber") || byText(a, b, "id"));
  else if (collectionName === "teachers") rows.sort((a, b) => byText(a, b, "name") || byText(a, b, "id"));
  else if (collectionName === "trades") rows.sort((a, b) => byText(a, b, "code") || byText(a, b, "id"));
  else if (collectionName === "batches") rows.sort((a, b) => byText(a, b, "name") || byText(a, b, "id"));
  else if (collectionName === "attendance_records") {
    rows.sort((a, b) =>
      String(b.date).localeCompare(String(a.date)) || byText(a, b, "rollNumber") || byText(a, b, "id"));
  } else if (collectionName === "audit_logs") {
    rows.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  } else if (collectionName === "device_registrations") {
    rows.sort((a, b) => byText(a, b, "id"));
  }

  const total = rows.length;
  const start = (page - 1) * pageSize;
  return {
    collection: collectionName,
    rows: rows.slice(start, start + pageSize),
    page,
    pageSize,
    total,
    hasMore: start + pageSize < total,
    truncated,
  };
}

// Credential export rows for one trade. ADMIN and PRINCIPAL only
// (credential sheets are privileged exports); the exported initial
// password is the configured policy, never a retrieved secret (Firebase
// Auth passwords cannot be read back).
async function exportTradeCredentials(ctx) {
  const caller = await ctx.requireAnyAuthenticated();
  if (caller.role !== "ADMIN" && caller.role !== "PRINCIPAL") {
    throw new HttpError("permission-denied", "Insufficient permissions for this operation.");
  }
  const data = ctx.data || {};
  const kind = String(data.kind || "").trim().toLowerCase();
  if (kind !== "teacher" && kind !== "student") {
    throw new HttpError("invalid-argument", "kind must be 'teacher' or 'student'.");
  }
  const tradeInput = typeof data.tradeId === "string" ? data.tradeId.trim() : "";
  if (!tradeInput) {
    throw new HttpError("invalid-argument", "Trade ID is required.");
  }
  const tradeDoc = await adminDb.collection("Trades").doc(tradeInput.toUpperCase()).get();
  if (!tradeDoc.exists) {
    throw new HttpError("not-found", "Trade not found.");
  }
  const tradeId = tradeDoc.id;

  if (kind === "teacher") {
    // A teacher belongs to this export when their profile trade matches OR
    // they hold a teacher assignment for the trade (assignments are managed
    // on the Assign page and historically did not always update the profile
    // tradeId). Union both, de-duplicated by document, so trade-changed and
    // assignment-only teachers are never silently missing.
    const snapshot = await adminDb.collection("Teachers").where("tradeId", "==", tradeId).get();
    const byId = new Map(snapshot.docs.map((doc) => [doc.id, doc]));
    const assignmentSnap = await adminDb
      .collection("teacher_assignments")
      .where("tradeId", "==", tradeId)
      .get();
    for (const aDoc of assignmentSnap.docs || []) {
      const teacherUid = String((aDoc.data() || {}).teacherUid || "").trim();
      if (!teacherUid || byId.has(teacherUid)) continue;
      const teacherDoc = await adminDb.collection("Teachers").doc(teacherUid).get();
      if (teacherDoc.exists) byId.set(teacherUid, teacherDoc);
    }
    const rows = [...byId.values()]
      .map((doc) => {
        const d = doc.data() || {};
        const joining = String(d.joiningDate || "").trim();
        const derivedLoginId = /^\d{4}-\d{2}-\d{2}$/.test(joining)
          ? `${tradeId}${joining.slice(8, 10)}${joining.slice(5, 7)}${joining.slice(0, 4)}@LMIT`
          : "";
        return {
          teacherName: d.name || "",
          teacherId: d.teacherId || doc.id,
          trade: tradeId,
          batch: d.batchId || "",
          loginId: d.loginId || derivedLoginId,
          passwordPolicy: "teacher",
        };
      })
      .sort((a, b) => String(a.teacherName).localeCompare(String(b.teacherName)));
    await logAudit({
      actorUid: caller.uid,
      targetUid: tradeId,
      action: AuditAction.CREDENTIALS_EXPORTED,
      details: { tradeId, exportKind: kind, rowCount: rows.length, exportedBy: caller.uid },
    });
    return { kind, tradeId, rows };
  }

  const snapshot = await adminDb.collection("Students").where("tradeId", "==", tradeId).get();
  const rows = snapshot.docs
    .map((doc) => {
      const d = doc.data() || {};
      const roll = d.rollNumber || "";
      return {
        studentName: d.name || "",
        rollNumber: roll,
        trade: tradeId,
        batch: d.batchId || "",
        loginId: d.loginId || `${roll}${tradeId}@LMIT`,
        passwordPolicy: "student",
      };
    })
    .sort((a, b) => String(a.rollNumber).localeCompare(String(b.rollNumber), undefined, { numeric: true }));
  await logAudit({
    actorUid: caller.uid,
    targetUid: tradeId,
    action: AuditAction.CREDENTIALS_EXPORTED,
    details: { tradeId, exportKind: kind, rowCount: rows.length, exportedBy: caller.uid },
  });
  return { kind, tradeId, rows };
}

// ---------------------------------------------------------------------------
// Students / teachers creation
// ---------------------------------------------------------------------------

const createStudent = async (ctx) => {
  const caller = await ctx.requireAdmin();
  const data = ctx.data || {};
  return provisionStudent(caller, data, {
    checkTradeBatchExists: true,
    requirePhone: false,
    requireTrade: false,
    useProvidedCredentials: studentUsesProvidedCredentials(data),
  });
};

const createTeacher = async (ctx) => {
  const caller = await ctx.requireAdmin();
  return provisionTeacher(caller, ctx.data || {}, { requirePhone: true });
};

// ---------------------------------------------------------------------------
// Bulk import (NEW)
// ---------------------------------------------------------------------------

// Upsert path for bulk import (ported from origin/main, adapted to the
// local ADMIN-only model): the roll number already exists, so update only
// the non-empty fields supplied in the row. Roll number, uid and the login
// email are never changed; empty values never erase stored data. When the
// trade changes, the derived Login ID (ROLL+TRADE@LMIT) is recomputed on
// both documents so login resolution stays consistent.
async function updateExistingStudent(caller, existingDoc, row, normalizedRollNumber) {
  const existing = existingDoc.data() || {};
  const studentDocId = existingDoc.id;
  const uid = existing.uid || existingDoc.id;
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
    updates.isActive = row.status === "ACTIVE";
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
  delete profileFields.phone;
  Object.assign(updates, profileFields);

  if (updates.tradeId) {
    const tradeDoc = await adminDb.collection("Trades").doc(updates.tradeId.toUpperCase()).get();
    if (!tradeDoc.exists) {
      throw new HttpError("not-found", "Specified trade does not exist.");
    }
    // Phase 2.2 (B2): store the canonical trade document ID.
    updates.tradeId = tradeDoc.id;
    updates.loginId = `${normalizedRollNumber}${tradeDoc.id}@LMIT`;
  }
  if (updates.batchId) {
    const batchDoc = await adminDb.collection("batches").doc(updates.batchId).get();
    if (!batchDoc.exists) {
      throw new HttpError("not-found", "Specified batch does not exist.");
    }
  }

  // Reserve the normalized phone only after all synchronous validations
  // above so a later validation error cannot leak a reservation.
  let reservedUpsertPhone = null;
  if (row.phone !== undefined && row.phone !== null) {
    const normalizedPhone = normalizePhoneNumber(row.phone);
    await reservePhoneNumber(normalizedPhone, uid, existing.phone || "");
    reservedUpsertPhone = normalizedPhone;
    updates.phone = normalizedPhone;
    updates.phoneNormalized = normalizedPhone;
  }

  const now = new Date();
  const batch = adminDb.batch();
  batch.update(adminDb.collection("Students").doc(studentDocId), { ...updates, updatedAt: now });

  // Profile mirror fields are already part of `updates` applied to Students/{uid} above; no separate users doc.
  try {
    await batch.commit();
  } catch (err) {
    if (reservedUpsertPhone !== null) {
      try {
        await reservePhoneNumber(existing.phone || "", uid, reservedUpsertPhone || "");
      } catch {
        // Best-effort rollback; original error is re-thrown below.
      }
    }
    throw err instanceof HttpError ? err : new HttpError("internal", "Failed to update student.");
  }

  if (updates.status) {
    try {
      await adminAuth.updateUser(uid, { disabled: updates.status !== "ACTIVE" });
    } catch (err) {
      console.error("Failed to sync Auth disabled state after student upsert.", err);
    }
  }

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

const bulkImportStudents = async (ctx) => {
  const caller = await ctx.requireAdmin();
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
    const rowHasTrade = isNonEmptyString(row.tradeId);
    const rowHasBatch = isNonEmptyString(row.batchId);
    if (!isNonEmptyString(row.name)) {
      invalidReason = "Name is required.";
    } else if (!isNonEmptyString(row.rollNumber)) {
      invalidReason = "Roll number is required.";
    } else if (!ROLL_NUMERIC_REGEX.test(String(row.rollNumber).trim())) {
      invalidReason = "Roll Number must contain digits only (0–9).";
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

    let tradeExists = !rowHasTrade;
    let batchExists = !rowHasBatch;
    let batchTradeId = "";
    try {
      if (rowHasTrade) {
        const tradeDoc = await adminDb
          .collection("Trades")
          .doc(row.tradeId.trim().toUpperCase())
          .get();
        tradeExists = tradeDoc.exists;
      }
      if (rowHasBatch) {
        const batchDoc = await adminDb.collection("batches").doc(row.batchId.trim()).get();
        batchExists = batchDoc.exists;
        if (batchExists && rowHasTrade) {
          batchTradeId = String(batchDoc.data()?.tradeId || "").trim();
        }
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
      if (mode === "upsert") {
        const existingSnap = await adminDb
          .collection("Students")
          .where("rollNumber", "==", normalizedRoll)
          .limit(1)
          .get();
        if (!existingSnap.empty) {
          const updated = await updateExistingStudent(caller, existingSnap.docs[0], row, normalizedRoll);
          push({
            index,
            rollNumber: updated.rollNumber,
            status: "updated",
            uid: updated.uid,
            email: updated.email,
            username: updated.username,
          });
          continue;
        }
      }
      const created = await provisionStudent(caller, row, {
        checkTradeBatchExists: true,
        requirePhone: false,
      });
      push({
        index,
        rollNumber: created.rollNumber,
        status: "created",
        uid: created.uid,
        email: created.email,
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
  const caller = await ctx.requireAdmin();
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

  const foundProfile = await findProfile(adminDb, targetAuthUser.uid);
  if (!foundProfile) {
    throw new HttpError("not-found", "Target user profile does not exist.");
  }
  const previousRole = foundProfile.role || null;
  await adminAuth.setCustomUserClaims(targetAuthUser.uid, { role });
  if (previousRole !== role) {
    const d = foundProfile.data || {};
    const now = new Date();
    const profileStatus = statusFromProfile(d);
    const base = { name: d.name || targetAuthUser.displayName || "", loginId: d.loginId || null, email: d.email || targetAuthUser.email || "", phone: d.phone || "", status: profileStatus, isActive: profileStatus === "ACTIVE", createdAt: d.createdAt || now, updatedAt: now };
    if (role === "TEACHER" || role === "STUDENT") base.tradeId = d.tradeId || "";
    if (role === "STUDENT") base.rollNumber = d.rollNumber || "";
    if (role === "PRINCIPAL") base.mustChangePassword = true;
    const { profileCollectionForRole } = require("./collections");
    const targetColl = profileCollectionForRole(role);
    const batch = adminDb.batch();
    batch.create(adminDb.collection(targetColl).doc(targetAuthUser.uid), base);
    batch.delete(foundProfile.ref);
    if (base.loginId) batch.set(registryRef(base.loginId), { role, accountUid: targetAuthUser.uid, createdAt: now }, { merge: true });
    await batch.commit();
  }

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
  const caller = await ctx.requireAdmin();
  const { userUid, status, enable } = ctx.data || {};

  if (!userUid || typeof userUid !== "string" || userUid.trim().length === 0) {
    throw new HttpError("invalid-argument", "User UID is required.");
  }
  let targetUid = userUid.trim();
  // Accept a student document ID (studentKey) as well as the Auth UID.
  const asStudent = await resolveStudentDoc(targetUid);
  if (asStudent) targetUid = studentAuthUidFromDoc(asStudent, targetUid);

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
  const caller = await ctx.requireAdmin();
  const { studentUid } = ctx.data || {};

  if (!studentUid || typeof studentUid !== "string" || studentUid.trim().length === 0) {
    throw new HttpError("invalid-argument", "Student UID is required.");
  }
  const trimmedUid = studentUid.trim();

  const resolvedStudentDoc = await resolveStudentDoc(trimmedUid);
  const studentRef = resolvedStudentDoc
    ? adminDb.collection("Students").doc(resolvedStudentDoc.id)
    : adminDb.collection("Students").doc(trimmedUid);
  const studentDoc = resolvedStudentDoc || (await studentRef.get());
  if (!studentDoc.exists) {
    throw new HttpError("not-found", "Student not found.");
  }
  const authUid = studentAuthUidFromDoc(studentDoc, trimmedUid);

  const now = new Date();
  const batch = adminDb.batch();
  batch.update(studentRef, { status: "INACTIVE", isActive: false, updatedAt: now });
  await batch.commit();

  try {
    await adminAuth.updateUser(authUid, { disabled: true });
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

// Permanent student deletion (ADMIN only). Deletes ONLY the students/{uid}
// and users/{uid} documents and the Firebase Auth account. Historical
// attendance_records documents (including their snapshots) are never
// touched, so reports continue to work after deletion.
//
// Failure order is deliberate: Firestore documents first, then Auth. If the
// Auth removal fails, the handler does NOT report success: it writes a
// STUDENT_DELETED audit entry marked partialFailure=AUTH_DELETE_FAILED and
// throws, so the caller knows reconciliation is needed. Retrying this
// endpoint is idempotent — with the Firestore docs gone it skips straight
// to the Auth removal and completes it.
function planStudentPermanentDeletion({ studentExists, userExists, rollNumber, expectedRollNumber }) {
  if (!studentExists && !userExists) {
    throw new HttpError("not-found", "Student not found.");
  }
  const snapshotRoll = rollNumber ? String(rollNumber).trim() : null;
  if (expectedRollNumber !== undefined && expectedRollNumber !== null && String(expectedRollNumber).trim() !== "") {
    const expected = String(expectedRollNumber).trim().toUpperCase();
    if (snapshotRoll && snapshotRoll.toUpperCase() !== expected) {
      throw new HttpError(
        "invalid-argument",
        "Roll number does not match the student record; deletion refused.",
      );
    }
  }
  const collectionsToDelete = [];
  if (studentExists) collectionsToDelete.push("students");
  if (userExists) collectionsToDelete.push("users");
  return { collectionsToDelete, rollNumber: snapshotRoll };
}

async function removeStudentAuthUser(authApi, uid) {
  try {
    await authApi.deleteUser(uid);
    return { alreadyGone: false };
  } catch (err) {
    if (err && typeof err === "object" && err.code === "auth/user-not-found") {
      return { alreadyGone: true };
    }
    throw err;
  }
}

async function permanentDeleteStudent(ctx) {
  const caller = await ctx.requireAdmin();
  const { studentUid, rollNumber: expectedRollNumber } = ctx.data || {};
  if (!studentUid || typeof studentUid !== "string" || studentUid.trim().length === 0) {
    throw new HttpError("invalid-argument", "Student UID is required.");
  }
  const trimmedUid = studentUid.trim();

  let studentDoc = await adminDb.collection("Students").doc(trimmedUid).get();
  if (!studentDoc.exists) {
    const byUid = await adminDb
      .collection("Students")
      .where("uid", "==", trimmedUid)
      .limit(1)
      .get();
    if (!byUid.empty) studentDoc = byUid.docs[0];
  }
  const studentRef = adminDb.collection("Students").doc(studentDoc.id);
  const authUid = studentAuthUidFromDoc(studentDoc, trimmedUid);
  const userDoc = studentDoc; // profile is Students/{authUid}; no separate users doc
  const snapshot = (studentDoc.exists && studentDoc.data()) || {};

  const plan = planStudentPermanentDeletion({
    studentExists: studentDoc.exists,
    userExists: userDoc.exists,
    rollNumber: snapshot.rollNumber,
    expectedRollNumber,
  });

  const batch = adminDb.batch();
  if (plan.collectionsToDelete.includes("students") || plan.collectionsToDelete.includes("users")) batch.delete(studentRef);
  if (snapshot.loginId) { const rr = registryRef(snapshot.loginId); if (rr) batch.delete(rr); }
  // Retire the permanent ID so it can never be reallocated to another student.
  addStudentUniqueIdRetirement(batch, adminDb, {
    uniqueId: snapshot.studentUniqueId,
    uid: authUid,
    studentDocId: studentDoc.id,
  });
  if (plan.collectionsToDelete.length > 0) await batch.commit();

  let authAlreadyGone = false;
  try {
    const removed = await removeStudentAuthUser(adminAuth, authUid);
    authAlreadyGone = removed.alreadyGone;
  } catch (err) {
    await logAudit({
      actorUid: caller.uid,
      targetUid: trimmedUid,
      action: AuditAction.STUDENT_DELETED,
      details: {
        studentUid: trimmedUid,
        rollNumber: plan.rollNumber,
        tradeId: snapshot.tradeId || "",
        batchId: snapshot.batchId || "",
        partialFailure: "AUTH_DELETE_FAILED",
        deletedBy: caller.uid,
      },
    });
    throw new HttpError(
      "internal",
      `Student records were deleted but the login account could not be removed (uid ${trimmedUid}). Retry the deletion to reconcile.`,
    );
  }

  // Phase 2: release the phone reservation only after the account is gone,
  // so the number becomes reusable. Never touches another user's entry
  // (releasePhoneNumber deletes only when the index owner matches).
  if (snapshot.phone) {
    await releasePhoneNumber(snapshot.phone, authUid);
  }

  await logAudit({
    actorUid: caller.uid,
    targetUid: trimmedUid,
    action: AuditAction.STUDENT_DELETED,
    details: {
      studentUid: trimmedUid,
      rollNumber: plan.rollNumber,
      name: snapshot.name || null,
      tradeId: snapshot.tradeId || "",
      batchId: snapshot.batchId || "",
      authAlreadyGone,
      deletedBy: caller.uid,
    },
  });

  return {
    uid: trimmedUid,
    rollNumber: plan.rollNumber,
    deleted: true,
    authAlreadyGone,
    notice: "Student permanently deleted. Historical attendance records were preserved.",
  };
}

async function softDeleteTeacher(ctx) {
  const caller = await ctx.requireAdmin();
  const { teacherUid } = ctx.data || {};

  if (!teacherUid || typeof teacherUid !== "string" || teacherUid.trim().length === 0) {
    throw new HttpError("invalid-argument", "Teacher UID is required.");
  }
  const trimmedUid = teacherUid.trim();

  const teacherRef = adminDb.collection("Teachers").doc(trimmedUid);
  const teacherDoc = await teacherRef.get();
  if (!teacherDoc.exists) {
    throw new HttpError("not-found", "Teacher not found.");
  }

  const now = new Date();
  const batch = adminDb.batch();
  batch.update(teacherRef, { status: "INACTIVE", isActive: false, updatedAt: now });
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

// Permanent teacher deletion (ADMIN only). Deletes ONLY the teachers/{uid}
// and users/{uid} documents and the Firebase Auth account, and only when no
// operational record still references the teacher. Historical
// attendance_records are never deleted or rewritten (a markedBy stamp on
// attendance does not block: it is not a reporting dimension). Deactivate
// (softDeleteTeacher above) remains the separate, reversible action.
//
// Failure order mirrors permanentDeleteStudent: Firestore documents first,
// then Auth, with a partialFailure audit entry if Auth removal fails. The
// authOnly path additionally reconciles the retry case where the documents
// are already gone but the Auth account remains.
const TEACHER_REFERENCE_LABELS = [
  ["teacher_assignments", "teacher assignment(s)"],
  ["student_addition_requests", "student addition request(s)"],
  ["attendance_permission_requests", "attendance permission request(s)"],
];

function planTeacherPermanentDeletion(input) {
  const expected = String(input.expectedLoginId || "").trim().toUpperCase();
  if (!expected) {
    throw new HttpError("invalid-argument", "Login ID confirmation is required; deletion refused.");
  }
  const snapshotLogin = input.loginId ? String(input.loginId).trim() : null;
  if (!input.teacherExists && !input.userExists && !input.authExists) {
    throw new HttpError("not-found", "Teacher not found.");
  }
  const blockers = collectBlockers(input.referenceCounts, TEACHER_REFERENCE_LABELS);
  if (blockers.length > 0) {
    const summary = blockers.map((b) => `${b.count} ${b.label}`).join(", ");
    throw new HttpError(
      "failed-precondition",
      `Teacher cannot be permanently deleted because records still reference this teacher: ${summary}. ` +
        "Remove the assignments/requests or deactivate the teacher instead. Historical attendance records are never deleted.",
    );
  }
  if (!input.teacherExists && !input.userExists) {
    // Auth-only reconciliation (docs already gone after a partial failure).
    return { collectionsToDelete: [], loginId: snapshotLogin, authOnly: true, blockers: [] };
  }
  // Legacy teachers may have no stored Login ID (pre-Login-ID accounts).
  // For those, confirmation may use another stable identifier shown in
  // the modal (teacherId or email) instead of being permanently blocked.
  const fallbacks = (input.fallbackIdentifiers || [])
    .map((v) => String(v || "").trim())
    .filter(Boolean);
  if (!snapshotLogin) {
    if (fallbacks.length === 0) {
      throw new HttpError(
        "invalid-argument",
        "Teacher Login ID is missing on the record; deletion refused.",
      );
    }
    if (!fallbacks.some((v) => v.toUpperCase() === expected)) {
      throw new HttpError(
        "invalid-argument",
        "Confirmation does not match the teacher record; deletion refused.",
      );
    }
  } else if (snapshotLogin.toUpperCase() !== expected && !fallbacks.some((v) => v.toUpperCase() === expected)) {
    throw new HttpError(
      "invalid-argument",
      "Login ID does not match the teacher record; deletion refused.",
    );
  }
  const collectionsToDelete = [];
  if (input.teacherExists) collectionsToDelete.push("teachers");
  if (input.userExists) collectionsToDelete.push("users");
  return { collectionsToDelete, loginId: snapshotLogin, authOnly: false, blockers: [] };
}

async function permanentDeleteTeacher(ctx) {
  const caller = await ctx.requireAdmin();
  const { teacherUid, loginId: expectedLoginId } = ctx.data || {};
  if (!isNonEmptyString(teacherUid)) {
    throw new HttpError("invalid-argument", "Teacher UID is required.");
  }
  const trimmedUid = teacherUid.trim();

  const teacherRef = adminDb.collection("Teachers").doc(trimmedUid);
  const teacherDoc = await teacherRef.get();
  const userDoc = teacherDoc; // profile is Teachers/{uid}
  const snapshot = (teacherDoc.exists && teacherDoc.data()) || {};
  const snapshotLoginId =
    snapshot.loginId ||
    (snapshot.tradeId && snapshot.joiningYear ? `${snapshot.tradeId}@${snapshot.joiningYear}` : null);

  let authExists = false;
  try {
    await adminAuth.getUser(trimmedUid);
    authExists = true;
  } catch (err) {
    if (!err || err.code !== "auth/user-not-found") throw err;
  }

  const referenceCounts = {};
  if (teacherDoc.exists || userDoc.exists || authExists) {
    const entries = await Promise.all(
      TEACHER_REFERENCE_LABELS.map(async ([collection]) => [
        collection,
        await countReferences(collection, "teacherUid", trimmedUid),
      ]),
    );
    for (const [collection, count] of entries) referenceCounts[collection] = count;
  }

  const plan = planTeacherPermanentDeletion({
    teacherExists: teacherDoc.exists,
    userExists: userDoc.exists,
    authExists,
    loginId: snapshotLoginId,
    expectedLoginId,
    fallbackIdentifiers: [snapshot.teacherId, snapshot.email],
    referenceCounts,
  });

  const batch = adminDb.batch();
  if (plan.collectionsToDelete.includes("teachers") || plan.collectionsToDelete.includes("users")) batch.delete(teacherRef);
  if (snapshot.loginId) { const rr = registryRef(snapshot.loginId); if (rr) batch.delete(rr); }
  if (plan.collectionsToDelete.length > 0) await batch.commit();

  let authAlreadyGone = false;
  try {
    const removed = await removeStudentAuthUser(adminAuth, trimmedUid);
    authAlreadyGone = removed.alreadyGone;
  } catch (err) {
    await logAudit({
      actorUid: caller.uid,
      targetUid: trimmedUid,
      action: AuditAction.TEACHER_DELETED,
      details: {
        teacherUid: trimmedUid,
        loginId: plan.loginId,
        tradeId: snapshot.tradeId || "",
        batchId: snapshot.batchId || "",
        partialFailure: "AUTH_DELETE_FAILED",
        deletedBy: caller.uid,
      },
    });
    throw new HttpError(
      "internal",
      `Teacher records were deleted but the login account could not be removed (uid ${trimmedUid}). Retry the deletion to reconcile.`,
    );
  }

  // Phase 2: release the phone reservation only after the account is gone
  // (owner-checked, so another user's index entry is never overwritten).
  if (snapshot.phone) {
    await releasePhoneNumber(snapshot.phone, trimmedUid);
  }

  await logAudit({
    actorUid: caller.uid,
    targetUid: trimmedUid,
    action: AuditAction.TEACHER_DELETED,
    details: {
      teacherUid: trimmedUid,
      loginId: plan.loginId,
      name: snapshot.name || null,
      tradeId: snapshot.tradeId || "",
      batchId: snapshot.batchId || "",
      authAlreadyGone,
      authOnlyReconcile: Boolean(plan.authOnly),
      referenceCounts,
      deletedBy: caller.uid,
    },
  });

  return {
    uid: trimmedUid,
    loginId: plan.loginId,
    deleted: true,
    authAlreadyGone,
    notice: "Teacher permanently deleted. Historical attendance records were preserved.",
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

  const studentDoc = await resolveStudentDoc(studentUid.trim());
  if (!studentDoc) {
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

  const result = normalizeFirestoreValue({
    ...data,
    uid: ownerUid,
    studentDocId: studentDoc.id,
    studentKey: studentDoc.id,
  });
  // Phase 8 (ported from local lineage): teachers never receive student
  // Login IDs (credential identifiers) in API responses.
  if (caller.role === "TEACHER") delete result.loginId;
  return result;
}

// Read-only attendance history for one student (used by the Individual
// Student Excel exporter). Authorization mirrors getStudent exactly:
// STUDENT own only, TEACHER only assigned trade/batch, PRINCIPAL any.
async function getStudentAttendanceHistory(ctx) {
  const caller = await ctx.requireCaller();
  if (!caller) {
    throw new HttpError("permission-denied", "Authentication required.");
  }

  const studentUid = ctx.data ? ctx.data.studentUid : undefined;
  if (!studentUid || typeof studentUid !== "string" || studentUid.trim().length === 0) {
    throw new HttpError("invalid-argument", "Student UID is required.");
  }
  const uid = studentUid.trim();

  const studentDoc = await resolveStudentDoc(uid);
  if (!studentDoc) {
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

  const legacyRecords = [];
  const seenLegacyIds = new Set();
  const seenLegacyKeys = new Set();
  for (const legacyKey of [ownerUid, studentDoc.id]) {
    if (!legacyKey || seenLegacyKeys.has(legacyKey)) continue;
    seenLegacyKeys.add(legacyKey);
    const snapshot = await adminDb
      .collection("attendance_records")
      .where("studentId", "==", legacyKey)
      .get();
    const legacySnap = await adminDb
      .collection("attendance_records")
      .where("studentUid", "==", legacyKey)
      .get();
    for (const doc of [...snapshot.docs, ...legacySnap.docs]) {
      if (seenLegacyIds.has(doc.id)) continue;
      seenLegacyIds.add(doc.id);
      legacyRecords.push(normalizeFirestoreValue({ id: doc.id, ...(doc.data() || {}) }));
    }
  }
  let records = legacyRecords.sort(
    (a, b) =>
      String(a.date || "").localeCompare(String(b.date || "")) ||
      String(a.id).localeCompare(String(b.id))
  );
  records = await overlayDailyAttendance(records);
  return { studentUid: ownerUid, studentDocId: studentDoc.id, records };
}

// Read-only attendance records for a bounded date range (report generation).
// Authorization mirrors listStudents: PRINCIPAL all students, TEACHER only
// assigned trade/batch students, STUDENT only their own records. Records
// are filtered to the caller's scope server-side; missing days simply have
// no record (never synthesized as ABSENT).
async function getAttendanceReportData(ctx) {
  const caller = await ctx.requireAnyAuthenticated();
  const data = ctx.data || {};
  const from = typeof data.from === "string" ? data.from.trim() : "";
  const to = typeof data.to === "string" ? data.to.trim() : "";
  if (!isValidDateString(from) || !isValidDateString(to) || from > to) {
    throw new HttpError(
      "invalid-argument",
      "A valid from/to date range (YYYY-MM-DD, from <= to) is required.",
    );
  }
  const rangeDays = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  if (rangeDays > 62) {
    throw new HttpError(
      "invalid-argument",
      "Maximum 62 days per report request; split larger ranges into multiple reports.",
    );
  }

  let allowedUids = null;
  if (caller.role === "TEACHER") {
    const scope = await getTeacherScope(caller.uid);
    if (!hasTeacherScope(scope)) {
      return { from, to, records: [] };
    }
    const scoped = await listStudentsInScope(scope);
    allowedUids = new Set(
      scoped.flatMap((s) => [s.id, s.data && s.data.uid].filter(Boolean))
    );
  } else if (caller.role === "STUDENT") {
    const resolved = await resolveStudentDoc(caller.uid);
    allowedUids = new Set([caller.uid, resolved && resolved.id].filter(Boolean));
  }

  const snapshot = await adminDb
    .collection("attendance_records")
    .where("date", ">=", from)
    .where("date", "<=", to)
    .get();
  let records = snapshot.docs
    .map((doc) => normalizeFirestoreValue({ id: doc.id, ...(doc.data() || {}) }))
    .filter((record) => !allowedUids || allowedUids.has(record.studentId || record.studentUid))
    .sort(
      (a, b) =>
        String(a.date || "").localeCompare(String(b.date || "")) ||
        String((a.studentId || a.studentUid) || "").localeCompare(String((b.studentId || b.studentUid) || "")) ||
        String(a.id || "").localeCompare(String(b.id || "")),
    );
  records = await overlayDailyAttendance(records);

  return { from, to, records };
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
    uid: d.uid || id,
    studentDocId: id,
    studentKey: id,
    name: d.name || "",
    email: d.email || "",
    // Stored Login ID for new-format accounts; derived for legacy records
    // (display only - never written back from here).
    loginId:
      d.loginId ||
      (d.rollNumber && d.tradeId
        ? `${String(d.rollNumber).toUpperCase()}${String(d.tradeId).trim().toUpperCase()}@LMIT`
        : null),
    studentUniqueId: isValidStudentUniqueId(d.studentUniqueId) ? d.studentUniqueId : null,
    rollNumber: d.rollNumber || "",
    tradeId: d.tradeId || "",
    batchId: d.batchId || "",
    status: profileStatusOf(d),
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

  if (caller.role === "PRINCIPAL" || caller.role === "ADMIN") {
    let query = adminDb.collection("Students");
    if (tradeId === "__unassigned__") {
      // Student Section view: only students with no trade assigned.
      query = query.where("tradeId", "==", "");
    } else if (tradeId) {
      query = query.where("tradeId", "==", tradeId);
    }
    if (batchId) {
      query = query.where("batchId", "==", batchId);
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
    // Phase 8 (ported): strip Login IDs from TEACHER-facing lists.
    records.forEach((rec) => delete rec.loginId);

    if (tradeId) {
      records = records.filter((student) => student.tradeId === tradeId);
    }
    if (batchId) {
      records = records.filter((student) => student.batchId === batchId);
    }
  } else {
    const doc = await resolveStudentDoc(caller.uid);
    if (doc) {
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
  // Derived for legacy records without a stored Login ID (display +
  // delete-confirmation; mirrors studentToRecord). Never written back here.
  const derivedYear =
    d.joiningYear ||
    (d.joiningDate && /^\d{4}-/.test(String(d.joiningDate))
      ? String(d.joiningDate).slice(0, 4)
      : null);
  const derivedLoginId =
    d.tradeId && derivedYear
      ? `${String(d.tradeId).trim().toUpperCase()}@${derivedYear}`
      : null;
  return {
    uid: id,
    teacherId: d.teacherId || null,
    joiningYear: d.joiningYear || derivedYear,
    joiningDate: d.joiningDate || "",
    loginId: d.loginId || derivedLoginId,
    name: d.name || "",
    email: d.email || "",
    username: d.username || "",
    phone: d.phone || "",
    address: d.address || "",
    designation: d.designation || "",
    tradeId: d.tradeId || "",
    batchId: d.batchId || "",
    status: profileStatusOf(d),
  };
}

async function listTeachers(ctx) {
  const caller = await ctx.requireAnyAuthenticated();
  const status = ctx.data ? ctx.data.status : undefined;

  if (status !== undefined && status !== null && status !== "" && !isValidStatus(status)) {
    throw invalidStatusError();
  }

  let teachers;

  if (caller.role === "PRINCIPAL" || caller.role === "ADMIN") {
    const snapshot = await adminDb.collection("Teachers").get();
    teachers = snapshot.docs.map((doc) => teacherToRecord(doc.id, doc.data()));
  } else if (caller.role === "TEACHER") {
    const doc = await adminDb.collection("Teachers").doc(caller.uid).get();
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

const ATTENDANCE_STATUSES = ["PRESENT", "ABSENT", "LATE", "HALF_DAY"];

function validateAttendanceInput(input) {
  const errors = [];
  const record = input && typeof input === "object" ? input : {};

  if (!record.studentUid || typeof record.studentUid !== "string" || !UID_REGEX.test(record.studentUid)) {
    errors.push({ field: "studentUid", message: "A valid student UID is required." });
  }

  if (!record.date || typeof record.date !== "string" || !isValidDateString(record.date)) {
    errors.push({ field: "date", message: "Date must be a valid YYYY-MM-DD date." });
  }

  // Daily model: subjects are not part of attendance. A supplied subjectId
  // is type-checked for backwards compatibility but never stored/used.
  if (
    record.subjectId !== undefined &&
    record.subjectId !== null &&
    record.subjectId !== "" &&
    typeof record.subjectId !== "string"
  ) {
    errors.push({ field: "subjectId", message: "Subject ID must be a string." });
  }
  const subjectId = null;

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
  const caller = await ctx.requireAdminOrTeacher();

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
      const studentDoc = await resolveStudentDoc(record.studentUid);
      if (!studentDoc) {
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

  // Snapshot student fields (name/roll/trade/batch) onto each daily record.
  // A missing student snapshot is recorded as null so the record is skipped
  // below instead of creating an orphan attendance document with no
  // snapshot (teachers already reject unknown students via scope checks).
  const studentSnapshots = new Map();
  const studentDocIds = new Map();
  await Promise.all(
    validated.map(async (record) => {
      try {
        const snap = await resolveStudentDoc(record.studentUid);
        studentSnapshots.set(record.studentUid, snap ? snap.data() || {} : null);
        studentDocIds.set(record.studentUid, snap ? snap.id : record.studentUid);
      } catch {
        studentSnapshots.set(record.studentUid, null);
        studentDocIds.set(record.studentUid, record.studentUid);
      }
    }),
  );

  const batch = adminDb.batch();
  const processed = [];
  const skipped = [];
  const pendingWrites = [];
  const seenDocIds = new Set();

  for (const record of validated) {
    if (studentSnapshots.get(record.studentUid) === null) {
      skipped.push({
        studentUid: record.studentUid,
        date: record.date,
        subjectId: record.subjectId,
        reason: "Student not found.",
      });
      continue;
    }

    const duplicate = await hasDuplicateAttendance({
      studentUid: record.studentUid,
      date: record.date,
      subjectId: record.subjectId,
    });

    const resolvedStudentDocId = studentDocIds.get(record.studentUid) || record.studentUid;
    const authUidForRecord = (studentSnapshots.get(record.studentUid) || {}).uid || resolvedStudentDocId;
    const docId = attendanceDocId(authUidForRecord, record.date);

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
      studentId: authUidForRecord,
      date: record.date,
      inTime: null,
      outTime: null,
      status: record.status,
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
  const caller = await ctx.requireAdminOrTeacher();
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

  const teacherDoc = await adminDb.collection("Teachers").doc(teacherUid).get();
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
  // TEACHER-only submission (ADMIN removed from student-addition entirely;
  // PRINCIPAL approves via approveStudentAdditionRequest below).
  const caller = await ctx.requireRole(["TEACHER"]);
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

  // FIX: a TEACHER always submits as themselves (no on-behalf-of path).
  const effectiveTeacherUid = caller.uid;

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

  assertNumericRollNumber(studentRollNumber.trim());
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
  // Phase 2: approval provisions a new student registration, so a valid
  // phone number is required at submission time (stored normalized).
  additionOptionals.phone = requirePhoneNumber(phone);

  const now = new Date();
  const requestId = `req-add-student-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 9)}`;

  // Phase 7 Correction: approval provisions a new student, so the email
  // must be entered manually at submission — never generated here.
  const normalizedEmail = normalizeEmailInput(email);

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
        "Student addition request submitted. Awaiting Administrator approval.",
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
  const rawInput = String(
    (ctx.data && (ctx.data.username ?? ctx.data.identifier)) || "",
  ).trim();
  // Phase 7 Correction — identifier resolution by role:
  //  - Genuine email-shaped input (contains a dot-TLD, e.g. name@lmit.edu):
  //    returned as-is for Firebase sign-in (all roles; ADMIN/PRINCIPAL
  //    email login is unchanged and needs no lookup).
  //  - Login ID forms (STUDENT ROLL+TRADE@LMIT e.g. 9601ELEC@LMIT; TEACHER
  //    {Trade}{DDMMYYYY}@LMIT e.g. ELECTRICAL15062026@LMIT): resolved through the
  //    stored loginId field to the account's real Auth email — the Login
  //    ID itself is never treated as an email or passed to Firebase Auth.
  //    PRINCIPAL is refused here (generic error): principals sign in by
  //    email only, so a stale principal loginId (= former email) can
  //    never be used as a back-door identifier. ADMIN resolution via
  //    loginId is retained exactly as before.
  //  - Only {email} is returned — no uid, role, or other account data.
  if (rawInput.includes("@")) {
    const lowerInput = rawInput.trim().toLowerCase();
    const isEmailShaped = EMAIL_REGEX.test(lowerInput);
    if (!isEmailShaped) {
      const regSnap = await registryRef(rawInput.trim().toUpperCase()).get();
      if (regSnap.exists) {
        const reg = regSnap.data() || {};
        const foundProfile = reg.accountUid ? await findProfile(adminDb, reg.accountUid, reg.role) : null;
        const found = foundProfile ? foundProfile.data : {};
        const loginEmail = found.email;
        const role = foundProfile ? foundProfile.role : "";
        const statusOk = statusFromProfile(found) === "ACTIVE";
        if (
          loginEmail && typeof loginEmail === "string" && loginEmail.trim() !== "" &&
          statusOk && (role === "STUDENT" || role === "TEACHER" || role === "ADMIN")
        ) {
          return { email: loginEmail.trim().toLowerCase() };
        }
      }
      generic();
    }
    // Email-shaped: fall through to the normalized-email return below.
  }
  const raw = normalizeUsername(rawInput);
  if (!raw) generic();
  if (raw.includes("@")) {
    if (!EMAIL_REGEX.test(raw)) generic();
    return { email: raw };
  }
  if (!USERNAME_REGEX.test(raw)) generic();
  const foundByUsername = await findProfilesByField("username", raw);
  if (!foundByUsername.length) generic();
  const email = foundByUsername[0].data?.email;
  if (!email || typeof email !== "string" || email.trim() === "") generic();
  return { email: email.trim().toLowerCase() };
}

async function listStudentAdditionRequests(ctx) {
  const caller = await ctx.requireAnyAuthenticated();
  if (caller.role === "STUDENT" || caller.role === "ADMIN") {
    throw new HttpError("permission-denied", "Students and administrators cannot list student addition requests.");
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
  // PRINCIPAL approves student additions (ADMIN removed from this workflow).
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
      email: req.email || undefined,
      phone: req.phone || undefined,
      address: req.address || undefined,
      dateOfBirth: req.dateOfBirth || undefined,
      admissionDate: req.admissionDate || undefined,
      parentGuardianName: req.parentGuardianName || undefined,
      parentGuardianPhone: req.parentGuardianPhone || undefined,
    },
    { checkTradeBatchExists: true, requirePhone: true },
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
  // PRINCIPAL rejects student additions (ADMIN removed from this workflow).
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
// Holiday requests (TEACHER/STUDENT submit; PRINCIPAL decides; ADMIN none)
// ---------------------------------------------------------------------------
// Deliberately separate from student-addition requests above. Roles are
// enforced here by explicit role guards (never hasPermission, whose ADMIN
// wildcard would wrongly admit ADMIN) and in Firestore rules for direct
// client reads. ADMIN is denied submission, listing, and decisions.

const HOLIDAY_REQUEST_MAX_DAYS = 31;
const HOLIDAY_REQUEST_STATUSES = ["PENDING", "APPROVED", "REJECTED"];

function validateHolidayRequestInput(data) {
  const fromDate = trimString((data || {}).fromDate);
  const toDate = trimString((data || {}).toDate);
  const reason = trimString((data || {}).reason).slice(0, 500);
  if (!isValidDateString(fromDate) || !isValidDateString(toDate)) {
    throw new HttpError("invalid-argument", "Valid from and to dates (YYYY-MM-DD) are required.");
  }
  if (toDate < fromDate) {
    throw new HttpError("invalid-argument", "To date cannot be before From date.");
  }
  const today = new Date().toISOString().slice(0, 10);
  if (fromDate < today) {
    throw new HttpError("invalid-argument", "Holiday requests must be for today or a future date.");
  }
  const spanDays = Math.round((Date.parse(toDate) - Date.parse(fromDate)) / 86400000) + 1;
  if (spanDays > HOLIDAY_REQUEST_MAX_DAYS) {
    throw new HttpError("invalid-argument", `Holiday request range cannot exceed ${HOLIDAY_REQUEST_MAX_DAYS} days.`);
  }
  if (!reason) {
    throw new HttpError("invalid-argument", "Reason is required.");
  }
  const tradeRaw = trimString((data || {}).tradeId || (data || {}).tradeCode).toUpperCase();
  return { fromDate, toDate, reason, tradeId: tradeRaw };
}

function serializeHolidayRequest(docSnap) {
  const x = docSnap.data() || {};
  const toIso = (v) => (v && typeof v.toDate === "function" ? v.toDate().toISOString() : null);
  return {
    requestId: docSnap.id,
    requesterUid: x.requesterUid || "",
    requesterRole: x.requesterRole || "",
    requesterName: x.requesterName || "",
    fromDate: x.fromDate || "",
    toDate: x.toDate || "",
    reason: x.reason || "",
    tradeId: x.tradeId || "",
    status: x.status || "PENDING",
    decidedBy: x.decidedBy || null,
    decidedAt: toIso(x.decidedAt),
    decisionRemark: x.decisionRemark || null,
    createdAt: toIso(x.createdAt),
    updatedAt: toIso(x.updatedAt),
  };
}


// ---------------------------------------------------------------------------
// Holidays: approved schema Holidays/{YYYY-MM-DD_HOLIDAYNAME}
// Fields only: name, date, description, scope, tradeIds, createdBy, createdAt
// ---------------------------------------------------------------------------
function holidayDocId(date, name) {
  const slug = String(name || "Holiday").trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "HOLIDAY";
  return `${date}_${slug}`;
}
function serializeHoliday(docSnap) {
  const x = docSnap.data() || {};
  return {
    id: docSnap.id,
    name: x.name || "",
    date: x.date || "",
    description: x.description || "",
    scope: x.scope || "GLOBAL",
    tradeIds: Array.isArray(x.tradeIds) ? x.tradeIds : [],
    createdBy: x.createdBy || "",
    createdAt: x.createdAt && typeof x.createdAt.toDate === "function" ? x.createdAt.toDate().toISOString() : (x.createdAt || null),
  };
}
async function validateHolidayTradeIds(scope, tradeIds) {
  const ids = [...new Set((tradeIds || []).map((t) => String(t || "").trim().toUpperCase()).filter(Boolean))];
  if (scope === "TRADE" && ids.length === 0) {
    throw new HttpError("invalid-argument", "Trade-specific holidays require at least one trade.");
  }
  for (const tid of ids) {
    const td = await adminDb.collection("Trades").doc(tid).get();
    if (!td.exists) throw new HttpError("not-found", `Specified trade does not exist: ${tid}.`);
  }
  return scope === "TRADE" ? ids : [];
}
function validateHolidayInput(data) {
  const name = trimString((data || {}).name || (data || {}).title);
  if (!name) throw new HttpError("invalid-argument", "Holiday name is required.");
  const date = trimString((data || {}).date);
  if (!isValidDateString(date)) throw new HttpError("invalid-argument", "Holiday date must be a valid YYYY-MM-DD date.");
  const rawTradeIds = Array.isArray((data || {}).tradeIds) ? data.tradeIds : ((data || {}).tradeId ? [data.tradeId] : []);
  let scope = trimString((data || {}).scope).toUpperCase();
  if (!scope) scope = rawTradeIds.length ? "TRADE" : "GLOBAL";
  if (!["GLOBAL", "TRADE"].includes(scope)) throw new HttpError("invalid-argument", "Holiday scope must be GLOBAL or TRADE.");
  const description = trimString((data || {}).description || name).slice(0, 500);
  return { name: name.slice(0, 120), date, description, scope, tradeIdsRaw: rawTradeIds };
}
async function createHoliday(ctx) {
  const caller = await ctx.requireRole(["ADMIN", "PRINCIPAL"]);
  const v = validateHolidayInput(ctx.data || {});
  const tradeIds = await validateHolidayTradeIds(v.scope, v.tradeIdsRaw);
  const docId = holidayDocId(v.date, v.name);
  const ref = adminDb.collection("Holidays").doc(docId);
  const existing = await ref.get();
  if (existing.exists) throw new HttpError("already-exists", `Holiday already exists for ${v.date}: ${v.name}.`);
  const now = new Date();
  await ref.create({ name: v.name, date: v.date, description: v.description, scope: v.scope, tradeIds, createdBy: caller.uid, createdAt: now });
  await logAudit({ actorUid: caller.uid, targetUid: docId, action: AuditAction.HOLIDAY_CREATED, details: { holidayId: docId, date: v.date, scope: v.scope } });
  return { id: docId, name: v.name, date: v.date, description: v.description, scope: v.scope, tradeIds, createdBy: caller.uid, createdAt: now.toISOString() };
}
async function listHolidays(ctx) {
  const caller = await ctx.requireAnyAuthenticated();
  const snap = await adminDb.collection("Holidays").orderBy("date", "asc").get();
  let holidays = snap.docs.map(serializeHoliday);
  if (caller.role === "TEACHER" || caller.role === "STUDENT") {
    const found = await findProfile(adminDb, caller.uid, caller.role);
    const myTrade = String((found && found.data.tradeId) || "").toUpperCase();
    holidays = holidays.filter((h) => h.scope !== "TRADE" || !h.tradeIds.length || (myTrade && h.tradeIds.map((t) => String(t).toUpperCase()).includes(myTrade)));
  }
  return { holidays };
}
async function deleteHoliday(ctx) {
  const caller = await ctx.requireRole(["ADMIN", "PRINCIPAL"]);
  const holidayId = trimString((ctx.data || {}).holidayId || (ctx.data || {}).id);
  if (!holidayId) throw new HttpError("invalid-argument", "Holiday ID is required.");
  const ref = adminDb.collection("Holidays").doc(holidayId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpError("not-found", "Holiday not found.");
  await ref.delete();
  await logAudit({ actorUid: caller.uid, targetUid: holidayId, action: AuditAction.HOLIDAY_DELETED, details: { holidayId } });
  return { id: holidayId, deleted: true };
}
async function updateHoliday(ctx) {
  const caller = await ctx.requireRole(["ADMIN", "PRINCIPAL"]);
  const data = ctx.data || {};
  const holidayId = trimString(data.holidayId || data.id);
  if (!holidayId) throw new HttpError("invalid-argument", "Holiday ID is required.");
  const ref = adminDb.collection("Holidays").doc(holidayId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpError("not-found", "Holiday not found.");
  const cur = snap.data() || {};
  const v = validateHolidayInput({ ...cur, ...data, name: data.name || cur.name, date: data.date || cur.date, description: data.description !== undefined ? data.description : cur.description, scope: data.scope || cur.scope, tradeIds: data.tradeIds !== undefined ? data.tradeIds : cur.tradeIds });
  const tradeIds = await validateHolidayTradeIds(v.scope, v.tradeIdsRaw);
  const newId = holidayDocId(v.date, v.name);
  const fields = { name: v.name, date: v.date, description: v.description, scope: v.scope, tradeIds };
  if (newId === holidayId) {
    await ref.update(fields);
  } else {
    const newRef = adminDb.collection("Holidays").doc(newId);
    if ((await newRef.get()).exists) throw new HttpError("already-exists", `Holiday already exists for ${v.date}: ${v.name}.`);
    const batch = adminDb.batch();
    batch.create(newRef, { ...fields, createdBy: cur.createdBy || caller.uid, createdAt: cur.createdAt || new Date() });
    batch.delete(ref);
    await batch.commit();
  }
  await logAudit({ actorUid: caller.uid, targetUid: newId, action: AuditAction.HOLIDAY_UPDATED, details: { holidayId: newId } });
  return { id: newId, ...fields };
}

async function submitHolidayRequest(ctx) {
  const caller = await ctx.requireTeacherOrStudent();
  const { fromDate, toDate, reason, tradeId } = validateHolidayRequestInput(ctx.data || {});
  if (tradeId) {
    const tradeDoc = await adminDb.collection("Trades").doc(tradeId).get();
    if (!tradeDoc.exists) {
      throw new HttpError("not-found", "Specified trade does not exist.");
    }
  }
  const foundCaller = await findProfile(adminDb, caller.uid, caller.role);
  const requesterName = (foundCaller && foundCaller.data.name) || caller.email || "";
  const now = new Date();
  const ref = await adminDb.collection("holiday_requests").add({
    requesterUid: caller.uid,
    requesterRole: caller.role,
    requesterName,
    fromDate,
    toDate,
    reason,
    tradeId,
    status: "PENDING",
    decidedBy: null,
    decidedAt: null,
    decisionRemark: null,
    createdAt: now,
    updatedAt: now,
  });
  await logAudit({
    actorUid: caller.uid,
    targetUid: ref.id,
    action: AuditAction.REQUEST_SUBMITTED,
    details: { requestId: ref.id, requesterRole: caller.role, fromDate, toDate, tradeId },
  });
  // Notify every ACTIVE principal (persistent notifications collection,
  // one document per principal with a deterministic id per request, so
  // retries cannot duplicate). Notification failure is logged but never
  // fails the already-saved request itself.
  try {
    const principalsSnap = await adminDb.collection("Principals").get();
    const activePrincipals = (principalsSnap.docs || []).filter((doc) => {
      if (doc.id === caller.uid) return false;
      const d = doc.data() || {};
      return d.isActive === true || String(d.status || "").toUpperCase() === "ACTIVE";
    });
    if (activePrincipals.length > 0) {
      const notifBatch = adminDb.batch();
      for (const pDoc of activePrincipals) {
        const notifRef = adminDb
          .collection("notifications")
          .doc(`holiday_${ref.id}_${pDoc.id}`);
        notifBatch.set(notifRef, {
          userId: pDoc.id,
          audienceUserId: pDoc.id,
          audienceRole: "principal",
          title: "New holiday request",
          body: `${requesterName || "A user"} submitted a holiday request from ${fromDate} to ${toDate}${tradeId ? ` (${tradeId})` : ""}.`,
          link: "/requests",
          type: "HOLIDAY_REQUEST_SUBMITTED",
          requestId: ref.id,
          read: false,
          createdAt: now,
          updatedAt: now,
        });
      }
      await notifBatch.commit();
    }
  } catch (err) {
    console.error("Failed to create principal holiday-request notifications.", err);
  }
  return { requestId: ref.id, status: "PENDING", fromDate, toDate, tradeId: tradeId || null };
}

async function listMyNotifications(ctx) {
  const caller = await ctx.requireAnyAuthenticated();
  const snapshot = await adminDb
    .collection("notifications")
    .where("audienceUserId", "==", caller.uid)
    .limit(100)
    .get();
  const notifications = (snapshot.docs || []).map((doc) =>
    normalizeFirestoreValue({ id: doc.id, ...(doc.data() || {}) }),
  );
  notifications.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return { notifications };
}

async function markNotificationRead(ctx) {
  const caller = await ctx.requireAnyAuthenticated();
  const notificationId = trimString((ctx.data || {}).notificationId);
  if (!notificationId) {
    throw new HttpError("invalid-argument", "Notification ID is required.");
  }
  const ref = adminDb.collection("notifications").doc(notificationId);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new HttpError("not-found", "Notification not found.");
  }
  if ((snap.data() || {}).audienceUserId !== caller.uid) {
    throw new HttpError("permission-denied", "Notification belongs to another user.");
  }
  await ref.update({ read: true, updatedAt: new Date() });
  return { notificationId, read: true };
}

async function markAllNotificationsRead(ctx) {
  const caller = await ctx.requireAnyAuthenticated();
  const snapshot = await adminDb
    .collection("notifications")
    .where("audienceUserId", "==", caller.uid)
    .limit(200)
    .get();
  const batch = adminDb.batch();
  let updated = 0;
  for (const doc of snapshot.docs || []) {
    if ((doc.data() || {}).read === true) continue;
    batch.update(doc.ref, { read: true, updatedAt: new Date() });
    updated += 1;
  }
  if (updated > 0) await batch.commit();
  return { updated };
}

async function listHolidayRequests(ctx) {
  const caller = await ctx.requireAnyAuthenticated();
  if (caller.role === "ADMIN") {
    throw new HttpError("permission-denied", "Administrators cannot view holiday requests.");
  }
  const statusFilter = trimString(ctx.data && ctx.data.status).toUpperCase();
  if (statusFilter && !HOLIDAY_REQUEST_STATUSES.includes(statusFilter)) {
    throw new HttpError("invalid-argument", "Invalid status. Allowed values: PENDING, APPROVED, REJECTED.");
  }
  let query = adminDb.collection("holiday_requests");
  if (caller.role === "TEACHER" || caller.role === "STUDENT") {
    query = query.where("requesterUid", "==", caller.uid);
  }
  if (statusFilter) query = query.where("status", "==", statusFilter);
  const snap = await query.limit(200).get();
  const requests = snap.docs.map(serializeHolidayRequest);
  requests.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return { requests };
}

async function decideHolidayRequest(ctx) {
  // PRINCIPAL only: requirePrincipal admits no other role, ADMIN included.
  const caller = await ctx.requirePrincipal();
  const data = ctx.data || {};
  const requestId = trimString(data.requestId);
  if (!requestId) throw new HttpError("invalid-argument", "Request ID is required.");
  const decision = trimString(data.decision).toUpperCase();
  if (decision !== "APPROVED" && decision !== "REJECTED") {
    throw new HttpError("invalid-argument", "Decision must be APPROVED or REJECTED.");
  }
  const ref = adminDb.collection("holiday_requests").doc(requestId);
  const remark = trimString(data.remark).slice(0, 500);
  // Transactional decision: the PENDING check and the write are atomic, so
  // simultaneous conflicting decisions cannot both succeed (the loser
  // retries on the updated document and fails the PENDING check). The
  // audit event is written only after the transaction commits.
  let req = null;
  await adminDb.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpError("not-found", "Holiday request not found.");
    req = snap.data() || {};
    if (req.status !== "PENDING") {
      throw new HttpError("failed-precondition", "Holiday request is not pending.");
    }
    // All transaction reads first (Firestore requires reads before writes).
    const holidayWrites = [];
    if (decision === "APPROVED") {
      const holName = String(req.reason || "Holiday").trim().slice(0, 120) || "Holiday";
      for (let d = new Date(`${req.fromDate}T00:00:00Z`); d <= new Date(`${req.toDate}T00:00:00Z`); d = new Date(d.getTime() + 86400000)) {
        const dateStr = d.toISOString().slice(0, 10);
        const hRef = adminDb.collection("Holidays").doc(holidayDocId(dateStr, holName));
        const hs = await tx.get(hRef);
        if (!hs.exists) holidayWrites.push({ hRef, dateStr, holName });
      }
    }
    tx.update(ref, {
      status: decision,
      decidedBy: caller.uid,
      decidedAt: new Date(),
      decisionRemark: remark || null,
      updatedAt: new Date(),
    });
    for (const { hRef, dateStr, holName } of holidayWrites) {
      tx.create(hRef, {
        name: holName,
        date: dateStr,
        description: String(req.reason || holName).slice(0, 500),
        scope: req.tradeId ? "TRADE" : "GLOBAL",
        tradeIds: req.tradeId ? [String(req.tradeId).toUpperCase()] : [],
        createdBy: caller.uid,
        createdAt: new Date(),
      });
    }
  });
  await logAudit({
    actorUid: caller.uid,
    targetUid: ref.id,
    action: decision === "APPROVED" ? AuditAction.REQUEST_APPROVED : AuditAction.REQUEST_REJECTED,
    details: { requestId: ref.id, requesterUid: req.requesterUid || "", decision, fromDate: req.fromDate || "", toDate: req.toDate || "" },
  });
  return { requestId: ref.id, status: decision };
}

// ---------------------------------------------------------------------------
// IoT devices (FIXED: hashed device sessions in Firestore)
// ---------------------------------------------------------------------------

const TOKEN_VALID_FOR_MINUTES = 60;

async function authenticateDevice(ctx) {
  const caller = await ctx.requireAdmin();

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
    .collection("Students")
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

  const studentAuthUid = student.uid || studentDoc.id;
  const duplicate = await hasDuplicateAttendance({
    studentUid: studentAuthUid,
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
  const docId = attendanceDocId(studentAuthUid, eventDate);
  const attendanceRef = adminDb.collection("attendance_records").doc(docId);
  try {
    await attendanceRef.create({
      studentId: studentAuthUid,
      date: eventDate,
      inTime: null,
      outTime: null,
      status: "PRESENT",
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

  // Missing check-in/out stays null (never invented); format is validated
  // below only when a value is supplied.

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
    requireAdminOrTeacher(caller);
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
    .collection("Students")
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
    checkInTime: bodyCheckInTime !== undefined && bodyCheckInTime !== null ? bodyCheckInTime : null,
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

  const docId = attendanceDocId(validated.studentUid, validated.date);
  const attendanceRef = adminDb.collection("attendance_records").doc(docId);

  try {
    await attendanceRef.create({
      studentId: validated.studentUid,
      date: validated.date,
      inTime: attendanceTimeValue(validated.date, validated.checkInTime),
      outTime: attendanceTimeValue(validated.date, validated.checkOutTime),
      status: validated.status,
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
  const caller = await ctx.requireAdmin();
  const {
    studentUid,
    name,
    tradeId,
    batchId,
    rollNumber,
    status,
    deviceUserId,
    username,
    email,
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
  const resolvedStudentDoc = await resolveStudentDoc(uid);
  const studentRef = resolvedStudentDoc
    ? adminDb.collection("Students").doc(resolvedStudentDoc.id)
    : adminDb.collection("Students").doc(uid);
  const studentDoc = resolvedStudentDoc || (await studentRef.get());
  if (!studentDoc.exists) {
    throw new HttpError("not-found", "Student not found.");
  }
  const authUid = studentAuthUidFromDoc(studentDoc, uid);
  const existingStudent = studentDoc.data() || {};

  const updateData = { updatedAt: new Date() };
  const usersSync = {};
  if (tradeId !== undefined && isNonEmptyString(tradeId)) {
    const requestedTradeId = String(tradeId).trim().toUpperCase();
    const existingTradeId = String(existingStudent.tradeId || "").trim();
    if (requestedTradeId === existingTradeId.toUpperCase()) {
      // Unchanged trade: keep the stored value as-is. Legacy students may
      // reference a trade document that no longer exists; editing another
      // field (e.g. status) must not fail or drop unrelated associations.
    } else {
      const tradeCheck = await adminDb.collection("Trades").doc(requestedTradeId).get();
      if (!tradeCheck.exists) throw new HttpError("not-found", "Trade not found.");
      // Phase 2.2 (B2): store the canonical trade document ID, not caller case.
      updateData.tradeId = tradeCheck.id;
      // Batch is no longer part of the student UI: changing the trade
      // drops any legacy batch association.
      if (batchId === undefined) updateData.batchId = "";
    }
  }
  if (batchId !== undefined && isNonEmptyString(batchId)) {
    const batchCheck = await adminDb.collection("batches").doc(String(batchId).trim()).get();
    if (!batchCheck.exists) throw new HttpError("not-found", "Batch not found.");
    updateData.batchId = String(batchId).trim();
  }
  // Trade/Batch integrity: when both are present, the batch must belong
  // to the trade. They are independently optional (trade-only or
  // batch-only legacy data is preserved).
  if (updateData.tradeId !== undefined || updateData.batchId !== undefined) {
    const existingForPair = studentDoc.data() || {};
    const finalTrade = updateData.tradeId || existingForPair.tradeId || "";
    const finalBatch =
      updateData.batchId !== undefined
        ? updateData.batchId
        : existingForPair.batchId || "";
    if (finalTrade && finalBatch) {
      const finalBatchDoc = await adminDb.collection("batches").doc(String(finalBatch).trim()).get();
      if (!finalBatchDoc.exists) throw new HttpError("not-found", "Batch not found.");
      const finalBatchTrade = String((finalBatchDoc.data() || {}).tradeId || "").trim();
      if (finalBatchTrade && finalBatchTrade.toUpperCase() !== String(finalTrade).trim().toUpperCase()) {
        throw new HttpError("failed-precondition", "Batch does not belong to the selected trade.");
      }
    }
  }
  if (rollNumber !== undefined && isNonEmptyString(rollNumber)) {
    assertNumericRollNumber(String(rollNumber).trim());
    const normalizedRollNumber = String(rollNumber).trim().toUpperCase();
    const rollSnapshot = await adminDb
      .collection("Students")
      .where("rollNumber", "==", normalizedRollNumber)
      .get();
    if (!rollSnapshot.empty && rollSnapshot.docs[0].id !== studentDoc.id) {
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
    updateData.isActive = status === "ACTIVE";
    usersSync.status = status;
    usersSync.isActive = status === "ACTIVE";
  }
  if (deviceUserId !== undefined && typeof deviceUserId === "string") {
    updateData.deviceUserId = deviceUserId;
  }
  if (name !== undefined) {
    if (!isNonEmptyString(name)) {
      throw new HttpError("invalid-argument", "Name must be a non-empty string.");
    }
    updateData.name = String(name).trim();
    usersSync.name = updateData.name;
  }
  if (username !== undefined && username !== null && String(username).trim() !== "") {
    const normalizedUsername = normalizeUsername(username);
    validateUsernameFormat(normalizedUsername);
    await assertUsernameAvailable(normalizedUsername, authUid);
    updateData.username = normalizedUsername;
    usersSync.username = normalizedUsername;
  }
  // Phase 7: ADMIN-only email change (this handler is requireAdmin).
  // Validated + uniqueness-checked BEFORE any phone reservation/write;
  // applied to Auth after the Firestore commit, with Firestore rollback
  // if the Auth update fails (existing email is never lost by a failure).
  let pendingStudentEmailChange = null;
  // Empty email means "unchanged" (students may have been created without
  // an email); only a non-empty supplied address triggers a change.
  if (email !== undefined && String(email || "").trim() !== "") {
    const normalizedEmail = normalizeEmailInput(email);
    const oldEmail = String(existingStudent.email || "").trim();
    if (normalizedEmail !== oldEmail.toLowerCase()) {
      await assertEmailAvailable(normalizedEmail, authUid);
      pendingStudentEmailChange = { oldEmail, newEmail: normalizedEmail };
      updateData.email = normalizedEmail;
      usersSync.email = normalizedEmail;
    }
  }
  const studentOptionals = optionalProfileFields(ctx.data, {
    dateOfBirth: "Date of birth",
    admissionDate: "Admission date",
  });
  delete studentOptionals.phone;
  for (const [field, value] of Object.entries(studentOptionals)) {
    updateData[field] = value;
    if (field === "address") usersSync[field] = value;
  }
  let reservedStudentPhone = null;
  if (phone !== undefined) {
    const normalizedPhone = normalizePhoneNumber(phone);
    await reservePhoneNumber(normalizedPhone, authUid, existingStudent.phone || "");
    reservedStudentPhone = normalizedPhone;
    updateData.phone = normalizedPhone;
    updateData.phoneNormalized = normalizedPhone;
    usersSync.phone = normalizedPhone;
    usersSync.phoneNormalized = normalizedPhone;
  }

  // Keep the Login ID (ROLL+TRADE@LMIT) in sync when roll/trade changes for
  // an assigned student. Editing never unassigns (empty trade is ignored
  // above), so an assigned student stays assigned.
  const finalRoll = updateData.rollNumber || existingStudent.rollNumber || "";
  const finalTrade = updateData.tradeId || existingStudent.tradeId || "";
  if ((updateData.rollNumber || updateData.tradeId) && finalTrade && finalRoll) {
    const syncedLoginId = `${String(finalRoll).toUpperCase()}${String(finalTrade).trim().toUpperCase()}@LMIT`;
    await assertLoginIdAvailable(syncedLoginId, studentDoc.id, authUid);
    updateData.loginId = syncedLoginId;
    usersSync.loginId = syncedLoginId;
  }
  // Keep a derived username in sync when the roll changes (custom
  // usernames are never touched). If the derived name is taken, keep the
  // existing username rather than failing the edit.
  if (updateData.rollNumber && existingStudent.username) {
    const wasDerived = existingStudent.username === deriveStudentUsername(existingStudent.rollNumber);
    if (wasDerived) {
      const derived = deriveStudentUsername(updateData.rollNumber);
      if (derived !== existingStudent.username) {
        const clashSnap = await adminDb.collection("Students").where("username", "==", derived).limit(1).get();
        if (clashSnap.empty || clashSnap.docs[0].id === authUid || clashSnap.docs[0].id === studentRef.id) {
          updateData.username = derived;
          usersSync.username = derived;
        }
      }
    }
  }

  try {
    // usersSync fields are merged into the Students doc update (no separate users doc).
    await studentRef.update({ ...updateData, ...usersSync });
    if (pendingStudentEmailChange) {
      try {
        await changeAuthEmail(authUid, pendingStudentEmailChange.newEmail);
      } catch (emailErr) {
        // Roll Firestore mirrors back to the previous email (best-effort)
        // so Auth and Firestore never diverge on a failed email change.
        try {
          const rollbackBatch = adminDb.batch();
          rollbackBatch.update(studentRef, { email: pendingStudentEmailChange.oldEmail, updatedAt: new Date() });
          await rollbackBatch.commit();
        } catch (rollbackErr) {
          console.error("Failed to roll back student email in Firestore after Auth email failure.", rollbackErr);
        }
        throw emailErr;
      }
    }
  } catch (err) {
    if (reservedStudentPhone !== null) {
      try {
        await reservePhoneNumber(existingStudent.phone || "", authUid, reservedStudentPhone || "");
      } catch {
        // Best-effort rollback; original error is re-thrown below.
      }
    }
    if (err instanceof HttpError) throw err;
    throw new HttpError("internal", "Failed to update student.");
  }
  if (status !== undefined) {
    try {
      await adminAuth.updateUser(authUid, { disabled: status !== "ACTIVE" });
    } catch (err) {
      console.error("Failed to update Auth disabled state for student status change.", err);
    }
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
    uid: authUid,
    studentDocId: studentDoc.id,
    studentKey: studentDoc.id,
    rollNumber: updated.rollNumber,
    tradeId: updated.tradeId ?? studentDoc.data()?.tradeId ?? "",
    batchId: updated.batchId ?? studentDoc.data()?.batchId ?? "",
    email: updated.email || "",
    loginId: updated.loginId || "",
    status: profileStatusOf(updated),
    notice: "Student updated successfully.",
  };
}

// ---------------------------------------------------------------------------
// Student trade assignment (ADMIN only): manual + bulk-by-roll-range.
// Assignment state lives on the student document (tradeId/batchId, "" when
// unassigned) plus the mirrored Login ID on both profile documents.
// ---------------------------------------------------------------------------

async function resolveAssignmentTarget(data) {
  const tradeIdRaw = data && data.tradeId;
  if (!isNonEmptyString(tradeIdRaw)) {
    throw new HttpError("invalid-argument", "Trade is required for assignment.");
  }
  const tradeDoc = await adminDb.collection("Trades").doc(String(tradeIdRaw).trim().toUpperCase()).get();
  if (!tradeDoc.exists) throw new HttpError("not-found", "Trade not found.");
  // Batch is optional: when supplied it must exist and belong to the trade.
  let batchId = "";
  if (isNonEmptyString(data && data.batchId)) {
    const batchDoc = await adminDb.collection("batches").doc(String(data.batchId).trim()).get();
    if (!batchDoc.exists) throw new HttpError("not-found", "Batch not found.");
    const batchTrade = String((batchDoc.data() || {}).tradeId || "").trim();
    if (batchTrade && batchTrade.toUpperCase() !== tradeDoc.id.toUpperCase()) {
      throw new HttpError("failed-precondition", "Batch does not belong to the selected trade.");
    }
    batchId = batchDoc.id;
  }
  return { tradeId: tradeDoc.id, batchId };
}

function loginIdForAssignment(rollNumber, tradeId) {
  return `${String(rollNumber || "").trim().toUpperCase()}${String(tradeId).trim().toUpperCase()}@LMIT`;
}

async function assignStudentToTrade(ctx) {
  const caller = await ctx.requireAdmin();
  const data = ctx.data || {};
  if (!isNonEmptyString(data.studentUid)) {
    throw new HttpError("invalid-argument", "Student UID is required.");
  }
  const uid = String(data.studentUid).trim();
  const target = await resolveAssignmentTarget(data);
  const resolvedStudentDoc = await resolveStudentDoc(uid);
  const studentRef = resolvedStudentDoc
    ? adminDb.collection("Students").doc(resolvedStudentDoc.id)
    : adminDb.collection("Students").doc(uid);
  const studentAuthUid = resolvedStudentDoc ? studentAuthUidFromDoc(resolvedStudentDoc, uid) : uid;
  // Phase 7: refuse assignment if the resulting Login ID is already taken.
  const preSnap = resolvedStudentDoc || (await studentRef.get());
  if (preSnap && preSnap.exists) {
    const preRoll = (preSnap.data() || {}).rollNumber || "";
    if (preRoll) {
      await assertLoginIdAvailable(
        loginIdForAssignment(preRoll, target.tradeId),
        studentRef.id,
        studentAuthUidFromDoc(preSnap, uid),
      );
    }
  }
  let assignedRoll = "";
  let loginId = null;
  await adminDb.runTransaction(async (tx) => {
    const snap = await tx.get(studentRef);
    if (!snap.exists) throw new HttpError("not-found", "Student not found.");
    const d = snap.data() || {};
    if (d.tradeId) {
      throw new HttpError(
        "failed-precondition",
        `Student is already assigned to trade ${d.tradeId}${d.batchId ? ` (batch ${d.batchId})` : ""}. Reassignment is not allowed; remove the student from that trade first.`,
      );
    }
    assignedRoll = d.rollNumber || "";
    loginId = assignedRoll ? loginIdForAssignment(assignedRoll, target.tradeId) : null;
    const now = new Date();
    tx.update(studentRef, {
      tradeId: target.tradeId,
      batchId: target.batchId,
      loginId,
      updatedAt: now,
    });
    if (loginId) tx.set(registryRef(loginId), { role: "STUDENT", accountUid: studentAuthUid, createdAt: now }, { merge: true });
  });
  await logAudit({
    actorUid: caller.uid,
    targetUid: uid,
    action: AuditAction.STUDENT_ASSIGNED,
    details: {
      studentUid: uid,
      rollNumber: assignedRoll,
      tradeId: target.tradeId,
      batchId: target.batchId,
      loginId,
      assignedBy: caller.uid,
    },
  });
  return {
    uid,
    tradeId: target.tradeId,
    batchId: target.batchId,
    loginId,
    notice: target.batchId
      ? `Student assigned to ${target.tradeId} (batch ${target.batchId}).`
      : `Student assigned to trade ${target.tradeId}.`,
  };
}

async function unassignStudent(ctx) {
  const caller = await ctx.requireAdmin();
  const data = ctx.data || {};
  if (!isNonEmptyString(data.studentUid)) {
    throw new HttpError("invalid-argument", "Student UID is required.");
  }
  const uid = String(data.studentUid).trim();
  const resolvedStudentDoc = await resolveStudentDoc(uid);
  const studentRef = resolvedStudentDoc
    ? adminDb.collection("Students").doc(resolvedStudentDoc.id)
    : adminDb.collection("Students").doc(uid);
  const studentAuthUid = resolvedStudentDoc ? studentAuthUidFromDoc(resolvedStudentDoc, uid) : uid;
  let previousTrade = "";
  let previousBatch = "";
  let roll = "";
  await adminDb.runTransaction(async (tx) => {
    const snap = await tx.get(studentRef);
    if (!snap.exists) throw new HttpError("not-found", "Student not found.");
    const d = snap.data() || {};
    if (!d.tradeId && !d.batchId) {
      throw new HttpError("failed-precondition", "Student is already unassigned.");
    }
    previousTrade = d.tradeId || "";
    previousBatch = d.batchId || "";
    roll = d.rollNumber || "";
    const now = new Date();
    tx.update(studentRef, { tradeId: "", batchId: "", loginId: null, updatedAt: now });
    if (d.loginId) tx.delete(registryRef(d.loginId));
  });
  await logAudit({
    actorUid: caller.uid,
    targetUid: uid,
    action: AuditAction.STUDENT_UNASSIGNED,
    details: {
      studentUid: uid,
      rollNumber: roll,
      previousTradeId: previousTrade,
      previousBatchId: previousBatch,
      assignedBy: caller.uid,
    },
  });
  return {
    uid,
    tradeId: "",
    batchId: "",
    loginId: null,
    notice: "Student removed from trade and returned to the unassigned section.",
  };
}

function parseRollRange(data) {
  assertNumericRollNumber(String((data || {}).startRoll || "").trim());
  assertNumericRollNumber(String((data || {}).endRoll || "").trim());
  const start = BigInt(String(data.startRoll).trim());
  const end = BigInt(String(data.endRoll).trim());
  if (start > end) {
    throw new HttpError("invalid-argument", "Starting Roll Number must be less than or equal to Ending Roll Number.");
  }
  return { startRoll: String(data.startRoll).trim(), endRoll: String(data.endRoll).trim(), start, end };
}

function rollInRange(rollNumber, start, end) {
  const roll = String(rollNumber || "").trim();
  if (!/^[0-9]+$/.test(roll)) return false;
  const n = BigInt(roll);
  return n >= start && n <= end;
}

async function computeBulkAssignCandidates({ start, end }) {
  const unassignedSnap = await adminDb.collection("Students").where("tradeId", "==", "").limit(2000).get();
  const allSnap = await adminDb.collection("Students").limit(2000).get();
  const truncated = unassignedSnap.size >= 2000 || allSnap.size >= 2000;
  const matched = [];
  const skipped = [];
  const unassigned = unassignedSnap.docs.map((d) => ({ id: d.id, data: d.data() || {} }));
  const byRoll = new Map();
  for (const s of unassigned) {
    const roll = String(s.data.rollNumber || "").trim();
    if (/^[0-9]+$/.test(roll) && rollInRange(roll, start, end)) {
      const group = byRoll.get(roll) || [];
      group.push(s);
      byRoll.set(roll, group);
    }
  }
  for (const s of unassigned) {
    const roll = String(s.data.rollNumber || "").trim();
    if (!/^[0-9]+$/.test(roll)) {
      skipped.push({ uid: s.id, rollNumber: roll, reason: "Roll Number is not numeric-only (legacy record)." });
      continue;
    }
    if (!rollInRange(roll, start, end)) continue;
    if ((byRoll.get(roll) || []).length > 1) {
      skipped.push({ uid: s.id, rollNumber: roll, reason: "Duplicate Roll Number among unassigned students." });
      continue;
    }
    if (s.data.status !== "ACTIVE") {
      skipped.push({ uid: s.id, rollNumber: roll, reason: `Status is ${s.data.status || "unknown"} (only ACTIVE students are assigned).` });
      continue;
    }
    matched.push({ uid: s.id, authUid: s.data.uid || s.id, rollNumber: roll, name: s.data.name || "" });
  }
  const unassignedIds = new Set(unassigned.map((s) => s.id));
  for (const d of allSnap.docs) {
    if (unassignedIds.has(d.id)) continue;
    const data = d.data() || {};
    const roll = String(data.rollNumber || "").trim();
    if (rollInRange(roll, start, end)) {
      skipped.push({
        uid: d.id,
        rollNumber: roll,
        reason: `Already assigned to ${data.tradeId || "(trade)"}${data.batchId ? `/${data.batchId}` : ""}.`,
      });
    }
  }
  matched.sort((a, b) => (BigInt(a.rollNumber) < BigInt(b.rollNumber) ? -1 : 1));
  return { matched, skipped, truncated };
}

async function previewBulkAssignByRollRange(ctx) {
  await ctx.requireAdmin();
  const data = ctx.data || {};
  const target = await resolveAssignmentTarget(data);
  const range = parseRollRange(data);
  const { matched, skipped, truncated } = await computeBulkAssignCandidates(range);
  return {
    tradeId: target.tradeId,
    batchId: target.batchId,
    startRoll: range.startRoll,
    endRoll: range.endRoll,
    matchedCount: matched.length,
    matched,
    skipped,
    truncated,
  };
}

async function assignStudentsByRollRange(ctx) {
  const caller = await ctx.requireAdmin();
  const data = ctx.data || {};
  const target = await resolveAssignmentTarget(data);
  const range = parseRollRange(data);
  const { matched, skipped } = await computeBulkAssignCandidates(range);
  const assigned = [];
  const lateSkipped = [...skipped];
  for (const candidate of matched) {
    const studentRef = adminDb.collection("Students").doc(candidate.uid);
    const candAuthUid = candidate.authUid || candidate.uid;
    try {
      await adminDb.runTransaction(async (tx) => {
        const snap = await tx.get(studentRef);
        if (!snap.exists) {
          const err = new HttpError("failed-precondition", "Student no longer exists.");
          err.studentUid = candidate.uid;
          throw err;
        }
        const d = snap.data() || {};
        if (d.tradeId) {
          const err = new HttpError("failed-precondition", `Already assigned to ${d.tradeId} at confirmation time.`);
          err.studentUid = candidate.uid;
          throw err;
        }
        if (!rollInRange(d.rollNumber, range.start, range.end)) {
          const err = new HttpError("failed-precondition", "Roll Number no longer in range.");
          err.studentUid = candidate.uid;
          throw err;
        }
        const loginId = loginIdForAssignment(d.rollNumber, target.tradeId);
        const now = new Date();
        tx.update(studentRef, { tradeId: target.tradeId, batchId: target.batchId, loginId, updatedAt: now });
        if (loginId) tx.set(registryRef(loginId), { role: "STUDENT", accountUid: candAuthUid, createdAt: now }, { merge: true });
      });
      assigned.push(candidate.uid);
    } catch (err) {
      lateSkipped.push({
        uid: candidate.uid,
        rollNumber: candidate.rollNumber,
        reason: (err && err.message) || "Assignment failed.",
      });
    }
  }
  await logAudit({
    actorUid: caller.uid,
    targetUid: target.tradeId,
    action: AuditAction.STUDENT_ASSIGNED,
    details: {
      bulk: true,
      tradeId: target.tradeId,
      batchId: target.batchId,
      startRoll: range.startRoll,
      endRoll: range.endRoll,
      assignedCount: assigned.length,
      skippedCount: lateSkipped.length,
      assignedBy: caller.uid,
    },
  });
  return {
    tradeId: target.tradeId,
    batchId: target.batchId,
    startRoll: range.startRoll,
    endRoll: range.endRoll,
    assignedCount: assigned.length,
    assignedUids: assigned,
    skipped: lateSkipped,
  };
}

// Plans a teacher Login ID change for a trade change: the Login ID is
// {Trade}{DDMMYYYY}@LMIT derived from the effective trade + joining date.
// Returns { nextLoginId, previousLoginId } (both null when nothing changes:
// legacy teachers without a Login ID are never renamed, and a missing/
// non-canonical joining date keeps the existing Login ID). Throws
// already-exists when the derived Login ID belongs to another account.
// Shared by updateTeacher (profile edit) and assignTeacherToTrade so a
// trade switch through either path keeps Login ID, registry and the Excel
// credential export consistent.
async function planTeacherLoginIdChange(uid, currentTeacher, effectiveTradeId, effectiveJoiningDateRaw) {
  if (!currentTeacher || !currentTeacher.loginId) {
    return { nextLoginId: null, previousLoginId: null };
  }
  const raw = String(effectiveJoiningDateRaw || "").trim();
  const compact = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? `${raw.slice(8, 10)}${raw.slice(5, 7)}${raw.slice(0, 4)}`
    : null;
  const trade = String(effectiveTradeId || "").trim().toUpperCase();
  if (!trade || !compact) return { nextLoginId: null, previousLoginId: null };
  const nextLoginId = `${trade}${compact}@LMIT`;
  if (nextLoginId === String(currentTeacher.loginId).toUpperCase()) {
    return { nextLoginId: null, previousLoginId: null };
  }
  const regSnap = await registryRef(nextLoginId).get();
  const loginClash = regSnap.exists && (regSnap.data() || {}).accountUid !== uid;
  const sameTradeSnap = await adminDb
    .collection("Teachers")
    .where("tradeId", "==", trade)
    .get();
  const teacherClash = sameTradeSnap.docs.some((doc) => {
    if (doc.id === uid) return false;
    const d = doc.data() || {};
    return d.loginId && String(d.loginId).toUpperCase() === nextLoginId;
  });
  if (loginClash || teacherClash) {
    throw new HttpError(
      "already-exists",
      `A teacher account with Login ID ${nextLoginId} already exists.`,
    );
  }
  return { nextLoginId, previousLoginId: String(currentTeacher.loginId) };
}

async function updateTeacher(ctx) {
  const caller = await ctx.requireAdmin();
  const {
    teacherUid, tradeId, batchId, status, username, email, phone, address, joiningDate, designation,
    joiningYear: joiningYearInput, teacherId: teacherIdInput,
  } = ctx.data;
  if (!isNonEmptyString(teacherUid)) {
    throw new HttpError("invalid-argument", "Teacher UID is required.");
  }
  const uid = String(teacherUid).trim();
  const teacherRef = adminDb.collection("Teachers").doc(uid);
  const teacherDoc = await teacherRef.get();
  if (!teacherDoc.exists) {
    throw new HttpError("not-found", "Teacher not found.");
  }

  const updateData = { updatedAt: new Date() };
  if (tradeId !== undefined && isNonEmptyString(tradeId)) {
    const requestedTradeId = String(tradeId).trim().toUpperCase();
    const existingTradeId = String((teacherDoc.data() || {}).tradeId || "").trim();
    if (requestedTradeId !== existingTradeId.toUpperCase()) {
      const tradeCheck = await adminDb.collection("Trades").doc(requestedTradeId).get();
      if (!tradeCheck.exists) throw new HttpError("not-found", "Trade not found.");
      // Phase 2.2 (B2): store the canonical trade document ID, not caller case.
      updateData.tradeId = tradeCheck.id;
    }
  }
  if (batchId !== undefined && isNonEmptyString(batchId)) {
    const batchCheck = await adminDb.collection("batches").doc(String(batchId).trim()).get();
    if (!batchCheck.exists) throw new HttpError("not-found", "Batch not found.");
    updateData.batchId = String(batchId).trim();
  }
  if (status !== undefined) {
    if (!isValidStatus(status)) throw invalidStatusError();
    updateData.status = status;
    updateData.isActive = status === "ACTIVE";
  }

  const usersSync = {};

  // Teacher ID / Joining Year profile fields. When the teacher already has
  // a Login ID ({Trade}{DDMMYYYY}@LMIT), keep it in sync with the effective
  // trade + joining date after an edit, rejecting collisions. Teachers
  // without a Login ID (legacy accounts) are never renamed by an edit.
  const currentTeacher = teacherDoc.data() || {};
  let joiningYearUpdate = null;
  let previousTeacherLoginId = null;
  if (joiningYearInput !== undefined && joiningYearInput !== null && String(joiningYearInput).trim() !== "") {
    joiningYearUpdate = Number(String(joiningYearInput).trim());
    if (!Number.isInteger(joiningYearUpdate) || joiningYearUpdate < 1900 || joiningYearUpdate > 2100) {
      throw new HttpError("invalid-argument", "Joining year must be a 4-digit year.");
    }
    updateData.joiningYear = joiningYearUpdate;
  }
  if (teacherIdInput !== undefined) {
    updateData.teacherId = String(teacherIdInput).trim() || null;
  }
  {
    const effectiveDateRaw =
      joiningDate !== undefined && joiningDate !== null && String(joiningDate).trim() !== ""
        ? String(joiningDate).trim()
        : String(currentTeacher.joiningDate || "").trim();
    const effectiveTrade = String(updateData.tradeId || currentTeacher.tradeId || "").trim().toUpperCase();
    const plan = await planTeacherLoginIdChange(uid, currentTeacher, effectiveTrade, effectiveDateRaw);
    if (plan.nextLoginId) {
      updateData.loginId = plan.nextLoginId;
      usersSync.loginId = plan.nextLoginId;
      previousTeacherLoginId = plan.previousLoginId;
    }
  }

  if (username !== undefined && username !== null && String(username).trim() !== "") {
    const normalizedUsername = normalizeUsername(username);
    validateUsernameFormat(normalizedUsername);
    await assertUsernameAvailable(normalizedUsername, uid);
    updateData.username = normalizedUsername;
    usersSync.username = normalizedUsername;
  }
  // Phase 7: ADMIN-only email change (requireAdmin above), synchronized
  // Auth <-> Firestore with rollback on Auth failure (see updateStudent).
  let pendingTeacherEmailChange = null;
  if (email !== undefined) {
    const normalizedEmail = normalizeEmailInput(email);
    const oldEmail = String(currentTeacher.email || "").trim();
    if (normalizedEmail !== oldEmail.toLowerCase()) {
      await assertEmailAvailable(normalizedEmail, uid);
      pendingTeacherEmailChange = { oldEmail, newEmail: normalizedEmail };
      updateData.email = normalizedEmail;
      usersSync.email = normalizedEmail;
    }
  }
  const teacherOptionals = optionalProfileFields(ctx.data, { joiningDate: "Joining date" });
  delete teacherOptionals.phone;
  for (const [field, value] of Object.entries(teacherOptionals)) {
    updateData[field] = value;
    if (field === "address") usersSync[field] = value;
  }
  // Keep joiningYear consistent with the (new) Joining Date: the Login ID
  // year and list/display year both derive from it.
  if (updateData.joiningDate && /^\d{4}-\d{2}-\d{2}$/.test(updateData.joiningDate)) {
    updateData.joiningYear = Number(updateData.joiningDate.slice(0, 4));
  }
  let teacherRegistrySync = null;
  if (previousTeacherLoginId && updateData.loginId && previousTeacherLoginId.toUpperCase() !== String(updateData.loginId).toUpperCase()) {
    const oldRegRef = registryRef(previousTeacherLoginId);
    const oldRegSnap = oldRegRef ? await oldRegRef.get() : null;
    if (oldRegSnap && oldRegSnap.exists && (oldRegSnap.data() || {}).accountUid === uid) {
      teacherRegistrySync = { oldRef: oldRegRef, newLoginId: updateData.loginId };
    }
  }
  let reservedTeacherPhone = null;
  if (phone !== undefined) {
    const normalizedPhone = normalizePhoneNumber(phone);
    await reservePhoneNumber(normalizedPhone, uid, currentTeacher.phone || "");
    reservedTeacherPhone = normalizedPhone;
    updateData.phone = normalizedPhone;
    updateData.phoneNormalized = normalizedPhone;
    usersSync.phone = normalizedPhone;
    usersSync.phoneNormalized = normalizedPhone;
  }

  try {
    const now = new Date();
    const writeBatch = adminDb.batch();
    writeBatch.update(teacherRef, { ...updateData, ...usersSync });
    if (updateData.loginId) {
      const newRegRef = registryRef(updateData.loginId);
      if (newRegRef) {
        writeBatch.set(
          newRegRef,
          { role: "TEACHER", accountUid: uid, createdAt: now, updatedAt: now },
          { merge: true },
        );
      }
    }
    if (teacherRegistrySync) {
      writeBatch.delete(teacherRegistrySync.oldRef);
    }
    await writeBatch.commit();
    if (pendingTeacherEmailChange) {
      try {
        await changeAuthEmail(uid, pendingTeacherEmailChange.newEmail);
      } catch (emailErr) {
        try {
          const rollbackBatch = adminDb.batch();
          rollbackBatch.update(teacherRef, { email: pendingTeacherEmailChange.oldEmail, updatedAt: new Date() });
          rollbackBatch.update(teacherRef, {
            email: pendingTeacherEmailChange.oldEmail,
            updatedAt: new Date(),
          });
          await rollbackBatch.commit();
        } catch (rollbackErr) {
          console.error("Failed to roll back teacher email in Firestore after Auth email failure.", rollbackErr);
        }
        throw emailErr;
      }
    }
  } catch (err) {
    if (reservedTeacherPhone !== null) {
      try {
        await reservePhoneNumber(currentTeacher.phone || "", uid, reservedTeacherPhone || "");
      } catch {
        // Best-effort rollback; original error is re-thrown below.
      }
    }
    if (err instanceof HttpError) throw err;
    throw new HttpError("internal", "Failed to update teacher.");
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
    teacherId: updated.teacherId || null,
    joiningYear: updated.joiningYear || null,
    joiningDate: updated.joiningDate || "",
    loginId: updated.loginId || null,
    name: updated.name || "",
    email: updated.email || "",
    username: updated.username || "",
    phone: updated.phone || "",
    address: updated.address || "",
    designation: updated.designation || "",
    tradeId: updated.tradeId,
    batchId: updated.batchId,
    status: profileStatusOf(updated),
    notice: "Teacher updated successfully.",
  };
}

// Excel/eSSL attendance sync. The handler is built with the Admin SDK handle
// and the existing audit logger; see src/attendanceSync.js for the logic.
const syncAttendance = createSyncAttendanceHandler({
  db: adminDb,
  audit: logAudit,
  HttpError,
});

// Read-only machine-id mapping preview for the sync program's --mapping-report.
const previewSyncMapping = createPreviewSyncMappingHandler({
  db: adminDb,
  HttpError,
});

// Sync-device-authenticated reads for the local Excel archive updater.
// Authorization is the shared device key (EXCEL_SYNC purpose) inside
// authenticateSyncDevice; no Firebase Auth caller is required or accepted here.
const listStudentsUsingSync = (ctx) =>
  listStudentsUsingSyncImpl(ctx, adminDb, { HttpError });
const getStudentAttendanceHistoryUsingSync = (ctx) =>
  getStudentAttendanceHistoryUsingSyncImpl(ctx, adminDb, { HttpError });

// Student Master Excel sync (dedicated STUDENT_MASTER_SYNC device purpose
// or PRINCIPAL Bearer). See src/attendanceSync.js; creation reuses
// provisionStudent above.
const syncStudentMaster = createStudentMasterSyncHandler({
  db: adminDb,
  auth: adminAuth,
  audit: logAudit,
  HttpError,
  provisionStudent,
  normalizePhoneNumber,
  reservePhoneNumber,
});
const previewStudentMasterSync = createPreviewStudentMasterSyncHandler({
  db: adminDb,
  auth: adminAuth,
  HttpError,
});

// ---------------------------------------------------------------------------
// Login ID verification (pre-login, unauthenticated): resolves a Login ID
// to its account (uid, role, email) using the login_id_registry and the
// active profile. This is stage 1 of the Login ID login flow: the caller
// then signs in with the resolved email + password via Firebase Auth
// (client-side signInWithEmailAndPassword), which performs the actual
// password verification. No password is ever stored or compared here.
// ---------------------------------------------------------------------------
async function verifyLoginId(ctx) {
  const data = ctx.data || {};
  const raw = data.loginId;
  if (typeof raw !== "string" || !raw.trim()) {
    throw new HttpError("invalid-argument", "loginId is required.");
  }
  const loginId = raw.trim();
  // Normalize consistently: Login IDs are stored upper-case, so an exact
  // lookup is tried first and the upper-case form second. If both forms
  // exist and point at different accounts the mapping is conflicting and
  // is rejected instead of silently picking one.
  const candidates = [...new Set([loginId, loginId.toUpperCase()])];
  let regSnap = null;
  let canonicalLoginId = loginId;
  for (const candidate of candidates) {
    const snap = await registryRef(candidate).get();
    if (!snap.exists) continue;
    if (regSnap && (snap.data() || {}).accountUid !== (regSnap.data() || {}).accountUid) {
      throw new HttpError("already-exists", `Login ID ${loginId} has conflicting registry mappings.`);
    }
    if (!regSnap) {
      regSnap = snap;
      canonicalLoginId = candidate;
    }
  }
  if (!regSnap) {
    // Phase 5 reconciliation fallback: accounts provisioned before the
    // registry existed (e.g. the production ADMIN) carry `loginId` on
    // their role profile but have no registry entry. Resolve read-only
    // from the profile collections; refuse ambiguous multi-account hits.
    const profileHits = await findProfilesByField("loginId", loginId)
      .catch(() => []);
    const upperHits = loginId.toUpperCase() === loginId
      ? profileHits
      : profileHits.concat(await findProfilesByField("loginId", loginId.toUpperCase()).catch(() => []));
    const uniqueUids = [...new Set(upperHits.map((h) => h.id))];
    if (uniqueUids.length === 1) {
      const hit = upperHits[0];
      const foundProfile = { role: hit.role || null, data: hit.data || {}, id: hit.id };
      // findProfilesByField returns collectionName; map via collections helper.
      const roleByCollection = { admins: "ADMIN", Principals: "PRINCIPAL", Teachers: "TEACHER", Students: "STUDENT" };
      foundProfile.role = roleByCollection[hit.collectionName] || foundProfile.role;
      const status = statusFromProfile(foundProfile.data);
      if (status !== "ACTIVE") {
        throw new HttpError("failed-precondition", `Account for Login ID ${loginId} is not active (status: ${status}).`);
      }
      const email = typeof foundProfile.data.email === "string" ? foundProfile.data.email : null;
      return { uid: hit.id, role: foundProfile.role, loginId, email };
    }
    if (uniqueUids.length > 1) {
      throw new HttpError("already-exists", `Login ID ${loginId} has conflicting profile mappings.`);
    }
    throw new HttpError("not-found", `Login ID not found: ${loginId}`);
  }
  const reg = regSnap.data() || {};
  const accountUid = reg.accountUid;
  if (!accountUid || typeof accountUid !== "string") {
    throw new HttpError("internal", "Registry entry is missing accountUid.");
  }
  const foundProfile = await findProfile(adminDb, accountUid, reg.role);
  if (!foundProfile) {
    throw new HttpError("not-found", `No profile found for account uid ${accountUid}.`);
  }
  // The role is resolved from the authoritative profile collection, never
  // from a frontend-supplied value; a registry/profile role disagreement
  // is a conflicting mapping and is rejected.
  if (reg.role && foundProfile.role !== String(reg.role).toUpperCase()) {
    throw new HttpError(
      "failed-precondition",
      `Registry role ${reg.role} does not match profile role ${foundProfile.role} for Login ID ${canonicalLoginId}.`,
    );
  }
  const status = statusFromProfile(foundProfile.data);
  if (status !== "ACTIVE") {
    throw new HttpError("failed-precondition", `Account for Login ID ${canonicalLoginId} is not active (status: ${status}).`);
  }
  const email = typeof foundProfile.data.email === "string" ? foundProfile.data.email : null;
  return { uid: accountUid, role: foundProfile.role, loginId: canonicalLoginId, email };
}

// Re-exported so server.js can resolve callers without importing authz twice.
module.exports = {
  handlers: null, // populated below
  provisionStudent,
  provisionTeacher,
  provisionPrincipal,
  resolveTeacherLoginId,
  applyAccountStatus,
  resolveStudentCredentials,
  studentUsesProvidedCredentials,
  deriveStudentUsername,
  normalizePhoneNumber,
  requirePhoneNumber,
  reservePhoneNumber,
  releasePhoneNumber,
  STUDENT_CONTACT_MESSAGE,
  allowedSelfProfileFields,
  assertSelfProfileFieldsAllowed,
  updateOwnProfile,
  parseRollRange,
  rollInRange,
  assertNumericRollNumber,
  studentKeyFromNameRoll,
  resolveStudentDoc,
  healthCheck,
  createTrade,
  listTrades,
  listTeacherAssignments,
  updateTrade,
  createBatch,
  updateBatch,
  permanentDeleteTrade,
  permanentDeleteBatch,
  planTradePermanentDeletion,
  planBatchPermanentDeletion,
  submitHolidayRequest,
  listMyNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  createHoliday,
  listHolidays,
  updateHoliday,
  deleteHoliday,
  holidayDocId,
  listHolidayRequests,
  decideHolidayRequest,
  validateHolidayRequestInput,
  assignTeacherToBatch,
  assignTeacherToTrade,
  removeTeacherAssignment,
  createStudent,
  createTeacher,
  bulkImportStudents,
  assignRole,
  enableDisableUser,
  softDeleteStudent,
  permanentDeleteStudent,
  planStudentPermanentDeletion,
  removeStudentAuthUser,
  softDeleteTeacher,
  permanentDeleteTeacher,
  planTeacherPermanentDeletion,
  updateStudent,
  assignStudentToTrade,
  unassignStudent,
  previewBulkAssignByRollRange,
  assignStudentsByRollRange,
  updateTeacher,
  getStudent,
  getStudentAttendanceHistory,
  getAttendanceReportData,
  listStudents,
  listStudentsUsingSync,
  getStudentAttendanceHistoryUsingSync,
  listTeachers,
  processAttendance,
  attendancePermissionRequest,
  studentAdditionRequest,
  resolveUsername,
  verifyLoginId,
  listStudentAdditionRequests,
  approveStudentAdditionRequest,
  rejectStudentAdditionRequest,
  authenticateDevice,
  receiveRfidEvent,
  processMachineAttendance,
  syncAttendance,
  previewSyncMapping,
  syncStudentMaster,
  previewStudentMasterSync,
  createPrincipal,
  listPrincipals,
  listAuditLogs,
  updatePrincipal,
  permanentDeletePrincipal,
  planPrincipalPermanentDeletion,
  normalizeEmailInput,
  assertEmailAvailable,
  requestAdminPasswordReset,
  verifyAdminPasswordResetOtp,
  completeAdminPasswordReset,
  exportTradeCredentials,
  getDatabaseOverview,
  listDatabaseRecords,
  databaseStudentRow,
  databaseTeacherRow,
  databaseTradeRow,
  databaseBatchRow,
  databaseAttendanceRow,
  databaseAuditRow,
  databaseDeviceRow,
};

// The frontend bulk-import service calls this endpoint `importStudents`
// (frontend/src/services/studentService.js); register it as an alias of the
// specified bulkImportStudents name so both transports work.
module.exports.handlers = {
  createTrade,
  listTrades,
  listTeacherAssignments,
  updateTrade,
  createBatch,
  updateBatch,
  permanentDeleteTrade,
  permanentDeleteBatch,
  planTradePermanentDeletion,
  planBatchPermanentDeletion,
  submitHolidayRequest,
  listMyNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  createHoliday,
  listHolidays,
  updateHoliday,
  deleteHoliday,
  holidayDocId,
  listHolidayRequests,
  decideHolidayRequest,
  validateHolidayRequestInput,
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
  permanentDeleteStudent,
  planStudentPermanentDeletion,
  removeStudentAuthUser,
  softDeleteTeacher,
  permanentDeleteTeacher,
  planTeacherPermanentDeletion,
  updateStudent,
  assignStudentToTrade,
  unassignStudent,
  previewBulkAssignByRollRange,
  assignStudentsByRollRange,
  updateTeacher,
  getStudent,
  getStudentAttendanceHistory,
  getAttendanceReportData,
  listStudents,
  listStudentsUsingSync,
  getStudentAttendanceHistoryUsingSync,
  listTeachers,
  processAttendance,
  attendancePermissionRequest,
  studentAdditionRequest,
  resolveUsername,
  verifyLoginId,
  listStudentAdditionRequests,
  approveStudentAdditionRequest,
  rejectStudentAdditionRequest,
  authenticateDevice,
  receiveRfidEvent,
  processMachineAttendance,
  syncAttendance,
  previewSyncMapping,
  syncStudentMaster,
  previewStudentMasterSync,
  createPrincipal,
  listPrincipals,
  listAuditLogs,
  updatePrincipal,
  permanentDeletePrincipal,
  planPrincipalPermanentDeletion,
  updateOwnProfile,
  requestAdminPasswordReset,
  verifyAdminPasswordResetOtp,
  completeAdminPasswordReset,
  exportTradeCredentials,
  getDatabaseOverview,
  listDatabaseRecords,
  databaseStudentRow,
  databaseTeacherRow,
  databaseTradeRow,
  databaseBatchRow,
  databaseAttendanceRow,
  databaseAuditRow,
  databaseDeviceRow,
  healthCheck,
};

// Trade-collection compatibility helpers (exported for tests).
module.exports.validateHolidayInput = validateHolidayInput;
module.exports.findTradeDocCompat = findTradeDocCompat;
module.exports.tradeCodeExistsCompat = tradeCodeExistsCompat;
module.exports.TRADE_COLLECTIONS = TRADE_COLLECTIONS;

// Keep tree-shaken imports referenced (used via ctx helpers in server.js).
void getCallerUser;
void requirePrincipal;
void requireTeacherOrAbove;
void requireAnyAuthenticated;
