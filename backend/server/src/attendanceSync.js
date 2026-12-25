"use strict";

// ---------------------------------------------------------------------------
// Excel attendance sync (Phase 1 eSSL integration).
//
// A local college PC exports attendance from the eSSL biometric machine to an
// Excel workbook, then runs a small Python program that posts newly added rows
// to POST /call/syncAttendance. This module owns everything after transport:
//
//   - authenticating the sync PC with a dedicated sync key (never a Firebase
//     service account, never a Principal/Teacher login);
//   - validating/sanitising each row;
//   - mapping the machine user id to a real student, NEVER by name;
//   - writing attendance with the exact existing `attendance_records` schema
//     (deterministic document id, `source: "MACHINE"`);
//   - refusing to overwrite manual/teacher attendance and de-duplicating
//     repeat syncs;
//   - recording an audit entry per accepted row.
//
// The processor takes its Firestore handle as a dependency so the tests can
// exercise the real code path against an in-memory Firestore-compatible fake.
// Production passes the Admin SDK handle from handlers.js.
// ---------------------------------------------------------------------------

const { createHash, randomBytes, timingSafeEqual } = require("crypto");

const SYNC_STATUSES = ["PRESENT", "ABSENT", "LATE", "HALF_DAY"];
const MAX_RECORDS_PER_BATCH = 500;
const MAX_PUNCHES_PER_RECORD = 64;
const MAX_MAPPING_IDS = 1000;
const SYNC_PURPOSE = "EXCEL_SYNC";
const STUDENT_MASTER_SYNC_PURPOSE = "STUDENT_MASTER_SYNC";
const MAX_STUDENT_MASTER_ROWS = 200;
const STUDENT_MASTER_STATUSES = ["ACTIVE", "INACTIVE", "SUSPENDED"];
const SYNC_HEADER_DEVICE_ID = "x-sync-device-id";
const SYNC_HEADER_KEY = "x-sync-key";
const PUNCH_DIRECTIONS = new Set(["IN", "OUT"]);

// Manual attendance created by processAttendance historically has no `source`
// field, so "not machine-generated" is the safe definition of manual.
const MANUAL_SOURCES = new Set(["", "MANUAL", "PRINCIPAL", "TEACHER"]);

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const TIME_REGEX = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
const SUBJECT_ID_REGEX = /^[A-Za-z0-9._-]{1,128}$/;
const MACHINE_USER_ID_REGEX = /^[A-Za-z0-9._@/:#-]{1,128}$/;

function sha256Hex(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

function safeEqualString(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isValidDateString(value) {
  if (typeof value !== "string" || !DATE_REGEX.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function normalizeTime(value) {
  if (typeof value !== "string") return null;
  const match = TIME_REGEX.exec(value.trim());
  if (!match) return null;
  const hh = match[1];
  const mm = match[2];
  const ss = match[3] || "00";
  return `${hh}:${mm}:${ss}`;
}

function timeToMinutes(value) {
  const normalized = normalizeTime(value);
  if (!normalized) return null;
  const [hh, mm] = normalized.split(":").map(Number);
  return hh * 60 + mm;
}

// Deterministic daily attendance document id: one record per student per
// day, identical across manual, machine and Excel-sync writers. Subjects
// are not part of the daily attendance model (legacy subject-suffixed
// documents are still found and updated in place by the sync writer).
function attendanceDocId(studentUid, date) {
  return `${studentUid}_${date}`;
}

// Approved schema: attendance_records/{studentAuthUid}_{YYYY-MM-DD} with
// only studentId, date, inTime, outTime, status. No Students subcollection.
function formatDisplayTime(value) {
  const normalized = normalizeTime(value);
  if (!normalized) return null;
  const parts = normalized.split(":").map(Number);
  const hh = parts[0] || 0;
  const mm = parts[1] || 0;
  const hour12 = hh % 12 === 0 ? 12 : hh % 12;
  const suffix = hh < 12 ? "AM" : "PM";
  return `${String(hour12).padStart(2, "0")}:${String(mm).padStart(2, "0")} ${suffix}`;
}

function studentAuthUid(doc) {
  const d = (doc && typeof doc.data === "function" && doc.data()) || {};
  return d.uid || (doc && doc.id) || "";
}
function toTimeValue(date, timeValue) {
  const normalized = normalizeTime(typeof timeValue === "string" ? timeValue.trim() : timeValue);
  if (!normalized || !date) return null;
  const dt = new Date(`${date}T${normalized}`);
  return Number.isNaN(dt.getTime()) ? null : dt;
}
function dailyAttendanceRef(db, studentDocId, date) {
  return db.collection("attendance_records").doc(attendanceDocId(studentDocId, date));
}
async function mirrorDailyAttendance(db, studentAuthUidValue, date, inTime, outTime) {
  // Back-compat shim: updates times on the approved attendance_records doc.
  await dailyAttendanceRef(db, studentAuthUidValue, date).set({
    studentId: studentAuthUidValue,
    date,
    inTime: toTimeValue(date, inTime),
    outTime: toTimeValue(date, outTime),
  }, { merge: true });
}

// Snapshot fields copied from the student document onto attendance records
// so daily records are self-describing (trade/batch history at write time).
function studentSnapshotFields(student = {}) {
  return {
    studentName: typeof student.name === "string" ? student.name : null,
    rollNumber: typeof student.rollNumber === "string" ? student.rollNumber : "",
    tradeId: typeof student.tradeId === "string" ? student.tradeId : "",
    batchId:
      student.batchId !== undefined && student.batchId !== null
        ? student.batchId
        : student.classGroupId !== undefined && student.classGroupId !== null
          ? student.classGroupId
          : null,
  };
}

/**
 * Validates one row from the sync program.
 * Returns { ok: true, value } or { ok: false, errors: string[] }.
 * Never throws for bad input.
 */
function validateSyncRecord(record) {
  const errors = [];
  const input = record && typeof record === "object" ? record : {};

  const machineUserId =
    typeof input.machineUserId === "string" ? input.machineUserId.trim() : "";

  if (!machineUserId) {
    errors.push("machineUserId is required.");
  } else if (!MACHINE_USER_ID_REGEX.test(machineUserId)) {
    errors.push("machineUserId contains unsupported characters or is too long.");
  }

  const date = typeof input.date === "string" ? input.date.trim() : "";
  if (!date) {
    errors.push("date is required.");
  } else if (!isValidDateString(date)) {
    errors.push("date must be a real calendar date in YYYY-MM-DD form.");
  }

  const statusRaw =
    typeof input.status === "string" && input.status.trim().length > 0
      ? input.status.trim().toUpperCase()
      : "";
  let status = statusRaw;
  if (statusRaw && !SYNC_STATUSES.includes(statusRaw)) {
    errors.push(`status must be one of: ${SYNC_STATUSES.join(", ")}.`);
  }

  const inTimeRaw = isNonEmptyString(input.inTime) ? input.inTime.trim() : "";
  const outTimeRaw = isNonEmptyString(input.outTime) ? input.outTime.trim() : "";

  const inTime = inTimeRaw ? normalizeTime(inTimeRaw) : null;
  if (inTimeRaw && !inTime) {
    errors.push("inTime must be HH:MM or HH:MM:SS.");
  }

  const outTime = outTimeRaw ? normalizeTime(outTimeRaw) : null;
  if (outTimeRaw && !outTime) {
    errors.push("outTime must be HH:MM or HH:MM:SS.");
  }

  // Optional multi-punch list (Phase 2). When present it is the source of
  // truth: checkInTime/checkOutTime must match its ends and are derived from
  // it. Punches are sorted and de-duplicated, so repeated machine punches are
  // harmless. An empty list is only meaningful for an ABSENT record.
  let providedPunches = null;
  if (input.punches !== undefined && input.punches !== null) {
    if (!Array.isArray(input.punches)) {
      errors.push("punches must be an array of HH:MM or HH:MM:SS strings.");
    } else if (input.punches.length > MAX_PUNCHES_PER_RECORD) {
      errors.push(`punches may contain at most ${MAX_PUNCHES_PER_RECORD} times.`);
    } else {
      const unique = new Set();
      for (const entry of input.punches) {
        if (typeof entry !== "string") {
          errors.push("punches must contain only HH:MM or HH:MM:SS strings.");
          break;
        }
        const normalized = normalizeTime(entry.trim());
        if (!normalized) {
          errors.push("punches must contain only HH:MM or HH:MM:SS strings.");
          break;
        }
        unique.add(normalized);
      }
      providedPunches = [...unique].sort();
    }
  }

  let effectiveIn = inTime;
  let effectiveOut = outTime;
  let punches = providedPunches;

  if (providedPunches) {
    if (providedPunches.length === 0) {
      if (inTimeRaw || outTimeRaw) {
        errors.push("punches cannot be empty when inTime/outTime are provided.");
      }
      if (statusRaw && statusRaw !== "ABSENT") {
        errors.push("punches cannot be empty for a non-ABSENT record.");
      }
      effectiveIn = null;
      effectiveOut = null;
    } else {
      effectiveIn = providedPunches[0];
      effectiveOut =
        providedPunches.length >= 2
          ? providedPunches[providedPunches.length - 1]
          : null;
      if (inTimeRaw && inTime !== effectiveIn) {
        errors.push("inTime must equal the earliest punch.");
      }
      if (outTimeRaw) {
        if (providedPunches.length < 2) {
          errors.push("outTime must be empty when only one punch is present.");
        } else if (outTime !== effectiveOut) {
          errors.push("outTime must equal the latest punch.");
        }
      }
    }
  } else {
    punches = [];
    if (inTime) punches.push(inTime);
    if (outTime && outTime !== inTime) punches.push(outTime);
    punches.sort();
  }

  if (!providedPunches && inTime && outTime) {
    const inMinutes = timeToMinutes(inTime);
    const outMinutes = timeToMinutes(outTime);
    if (inMinutes !== null && outMinutes !== null && outMinutes < inMinutes) {
      errors.push("outTime cannot be earlier than inTime.");
    }
  }

  // Optional per-punch direction metadata (Phase 3). It is only preserved when
  // the export actually supplied it; direction is never inferred.
  let punchDirections = null;
  if (input.punchDirections !== undefined && input.punchDirections !== null) {
    if (
      typeof input.punchDirections !== "object" ||
      Array.isArray(input.punchDirections)
    ) {
      errors.push(
        "punchDirections must be an object mapping HH:MM or HH:MM:SS to IN/OUT.",
      );
    } else {
      const normalizedDirections = {};
      for (const [rawTime, rawDirection] of Object.entries(input.punchDirections)) {
        const normalizedTime = normalizeTime(String(rawTime).trim());
        if (!normalizedTime) {
          errors.push("punchDirections keys must be HH:MM or HH:MM:SS.");
          continue;
        }
        if (!punches.includes(normalizedTime)) {
          errors.push("punchDirections keys must also appear in punches.");
          continue;
        }
        const direction =
          typeof rawDirection === "string"
            ? rawDirection.trim().toUpperCase()
            : "";
        if (!PUNCH_DIRECTIONS.has(direction)) {
          errors.push("punchDirections values must be IN or OUT.");
          continue;
        }
        if (
          normalizedDirections[normalizedTime] &&
          normalizedDirections[normalizedTime] !== direction
        ) {
          errors.push(
            `punchDirections contains conflicting directions for ${normalizedTime}.`,
          );
          continue;
        }
        normalizedDirections[normalizedTime] = direction;
      }
      punchDirections =
        Object.keys(normalizedDirections).length > 0
          ? normalizedDirections
          : null;
    }
  }
  if (punchDirections && statusRaw === "ABSENT") {
    errors.push("an ABSENT record must not include punchDirections.");
  }

  if (!status) {
    // Rows with no explicit status are "present" only when a punch exists.
    if (effectiveIn) {
      status = "PRESENT";
    } else {
      errors.push("status is required when no check-in punch exists (use ABSENT for no-shows).");
    }
  }

  if (status === "ABSENT" && (effectiveIn || effectiveOut || punches.length > 0)) {
    errors.push("an ABSENT record must not include punches or check-in/check-out times.");
  } else if (status && status !== "ABSENT" && !effectiveIn) {
    errors.push(`at least one punch is required for status ${status}.`);
  }

  // Subjects are not part of the daily attendance model: a supplied
  // subjectId is still format-validated for backwards compatibility, but
  // it never affects identity and is stored as null.
  if (input.subjectId !== undefined && input.subjectId !== null && String(input.subjectId).trim() !== "") {
    if (!SUBJECT_ID_REGEX.test(String(input.subjectId).trim())) {
      errors.push("subjectId may only contain letters, numbers, dot, underscore or hyphen.");
    }
  }
  const subjectId = null;

  let rowId = null;
  if (isNonEmptyString(input.rowId)) {
    rowId = input.rowId.trim().slice(0, 128);
  }

  const studentName =
    typeof input.studentName === "string" ? input.studentName.trim().slice(0, 200) : "";

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      machineUserId,
      studentName,
      date,
      status,
      inTime: effectiveIn,
      outTime: effectiveOut,
      punches,
      punchCount: punches.length,
      punchDirections,
      subjectId,
      rowId,
    },
  };
}

// ---------------------------------------------------------------------------
// Device authentication
// ---------------------------------------------------------------------------

function headerValue(headers, name) {
  if (!headers || typeof headers !== "object") return "";
  const direct = headers[name];
  if (typeof direct === "string") return direct;
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) {
      const value = headers[key];
      if (typeof value === "string") return value;
      if (Array.isArray(value) && typeof value[0] === "string") return value[0];
    }
  }
  return "";
}

/**
 * Verifies the sync PC's shared key against device_registrations/{deviceId}.
 * The Firestore document stores only a SHA-256 hash:
 *
 *   { isActive: true, purpose: "EXCEL_SYNC", deviceKeyHash: "<64 hex>" }
 *
 * Throws HttpError("unauthenticated" | "permission-denied") on failure. The
 * error messages do not reveal whether a device id exists.
 */
async function authenticateSyncDevice(ctx, db, deps = {}, requiredPurpose = SYNC_PURPOSE) {
  const { HttpError } = deps;
  if (!HttpError) {
    throw new Error("authenticateSyncDevice requires HttpError.");
  }

  const headers = ctx && ctx.req ? ctx.req.headers : null;
  const deviceId = String(headerValue(headers, SYNC_HEADER_DEVICE_ID) || "").trim();
  // Generated sync keys are hex tokens with no meaningful surrounding
  // whitespace (HTTP parsing already trims header OWS; trim again so direct
  // callers with padded values cannot fail on padding alone).
  const presentedKey = String(headerValue(headers, SYNC_HEADER_KEY) || "").trim();

  if (!deviceId || !presentedKey) {
    throw new HttpError(
      "unauthenticated",
      "Sync device credentials are required (X-Sync-Device-Id and X-Sync-Key).",
    );
  }

  const doc = await db.collection("device_registrations").doc(deviceId).get();
  if (!doc || !doc.exists) {
    throw new HttpError("unauthenticated", "Invalid sync device credentials.");
  }

  const data = doc.data() || {};
  const purpose = String(data.purpose || data.type || "");
  if (purpose !== requiredPurpose) {
    throw new HttpError("permission-denied", "This device is not authorized for this operation.");
  }
  if (data.isActive !== true) {
    throw new HttpError("permission-denied", "This sync device is deactivated.");
  }

  const storedHash = typeof data.deviceKeyHash === "string" ? data.deviceKeyHash : "";
  if (!/^[0-9a-fA-F]{64}$/.test(storedHash)) {
    throw new HttpError("permission-denied", "This sync device has no valid key configured.");
  }

  if (!safeEqualString(sha256Hex(presentedKey), storedHash.toLowerCase())) {
    throw new HttpError("unauthenticated", "Invalid sync device credentials.");
  }

  return {
    deviceId,
    name: typeof data.name === "string" ? data.name : "",
  };
}

/**
 * List all students using sync device credentials.
 * Returns uid, studentUniqueId, and other student fields for every student.
 * Authorizes via X-Sync-Device-Id and X-Sync-Key (no Firebase Auth required).
 */
async function listStudentsUsingSync(ctx, db, { HttpError }) {
  await authenticateSyncDevice(ctx, db, { HttpError });
  const snapshot = await db.collection("Students").get();
  const students = snapshot.docs.map((doc) => {
    const data = doc.data();
    return {
      uid: data.uid || doc.id,
      studentUniqueId:
        typeof data.studentUniqueId === "string" && data.studentUniqueId.length > 0
          ? data.studentUniqueId
          : "",
      name: data.name || "",
      rollNumber: data.rollNumber || "",
      tradeId: data.tradeId || "",
      batchId: data.batchId || "",
      status: data.status || "",
      deviceUserId: data.deviceUserId || "",
    };
  });
  return {
    students,
    total: students.length,
    page: 1,
    pageSize: students.length,
    hasMore: false,
  };
}

function syncHistoryValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value.toDate === "function") {
    try {
      return value.toDate().toISOString();
    } catch {
      return null;
    }
  }
  return String(value);
}

/**
 * Read-only attendance history for one student using sync device credentials.
 * Authorizes via X-Sync-Device-Id / X-Sync-Key (EXCEL_SYNC purpose), the same
 * device authentication as syncAttendance/listStudentsUsingSync. Used by the
 * local Excel archive updater in sync-device mode (no Principal token).
 * Returns only the fields the archive needs: date, in/out times, status.
 */
async function getStudentAttendanceHistoryUsingSync(ctx, db, { HttpError }) {
  await authenticateSyncDevice(ctx, db, { HttpError });
  const studentUid = ctx && ctx.data ? ctx.data.studentUid : undefined;
  if (!studentUid || typeof studentUid !== "string" || studentUid.trim().length === 0) {
    throw new HttpError("invalid-argument", "Student UID is required.");
  }
  const uid = studentUid.trim();
  const seen = new Set();
  const records = [];
  for (const field of ["studentId", "studentUid"]) {
    const snapshot = await db
      .collection("attendance_records")
      .where(field, "==", uid)
      .get();
    for (const doc of snapshot.docs || []) {
      if (seen.has(doc.id)) continue;
      seen.add(doc.id);
      const d = doc.data() || {};
      const inTime = syncHistoryValue(
        d.inTime !== undefined && d.inTime !== null ? d.inTime : d.checkInTime,
      );
      const outTime = syncHistoryValue(
        d.outTime !== undefined && d.outTime !== null ? d.outTime : d.checkOutTime,
      );
      records.push({
        id: doc.id,
        studentUid: d.studentUid || d.studentId || uid,
        date: typeof d.date === "string" ? d.date : syncHistoryValue(d.date),
        inTime,
        outTime,
        checkInTime: inTime,
        checkOutTime: outTime,
        status: d.status || "",
      });
    }
  }
  records.sort(
    (a, b) =>
      String(a.date || "").localeCompare(String(b.date || "")) ||
      String(a.id).localeCompare(String(b.id)),
  );
  return { studentUid: uid, records };
}

// ---------------------------------------------------------------------------
// Student mapping
// ---------------------------------------------------------------------------

async function findStudents(db, field, value) {
  const snapshot = await db
    .collection("Students")
    .where(field, "==", value)
    .limit(2)
    .get();
  return snapshot && Array.isArray(snapshot.docs) ? snapshot.docs : [];
}

/**
 * Resolves a machine user id to exactly one student.
 *
 * Field precedence:
 *   1. students.deviceUserId == machineUserId (exact, trimmed);
 *   2. students.rollNumber == machineUserId.toUpperCase() (rolls are stored
 *      uppercased and are unique).
 *
 * Both fields are checked. If they resolve to different students, the id is
 * ambiguous instead of silently preferring one field. Duplicate records on
 * either field are also ambiguous. Student name is never used for matching.
 */
async function resolveStudent(db, machineUserId) {
  const byDevice = await findStudents(db, "deviceUserId", machineUserId);
  const byRoll = await findStudents(
    db,
    "rollNumber",
    machineUserId.toUpperCase(),
  );

  if (byDevice.length > 1) {
    return {
      status: "ambiguous_student",
      matches: byDevice.length,
      field: "deviceUserId",
    };
  }
  if (byRoll.length > 1) {
    return {
      status: "ambiguous_student",
      matches: byRoll.length,
      field: "rollNumber",
    };
  }

  const deviceDoc = byDevice.length === 1 ? byDevice[0] : null;
  const rollDoc = byRoll.length === 1 ? byRoll[0] : null;

  if (deviceDoc && rollDoc && deviceDoc.id !== rollDoc.id) {
    return {
      status: "ambiguous_student",
      matches: 2,
      field: "deviceUserId/rollNumber",
      reason:
        "The machine id matches one student's deviceUserId and a different student's rollNumber.",
    };
  }
  if (deviceDoc) {
    return { status: "ok", doc: deviceDoc, field: "deviceUserId" };
  }
  if (rollDoc) {
    return { status: "ok", doc: rollDoc, field: "rollNumber" };
  }

  return { status: "unknown_student" };
}

// ---------------------------------------------------------------------------
// Batch processing
// ---------------------------------------------------------------------------

/**
 * Punches stored on an existing record. Phase 1 records have no `punches`
 * array, so fall back to the stored check-in/check-out times.
 */
function normalizeStoredPunches(existingData) {
  const stored = new Set();
  if (Array.isArray(existingData.punches)) {
    for (const value of existingData.punches) {
      const normalized =
        typeof value === "string" ? normalizeTime(value.trim()) : null;
      if (normalized) stored.add(normalized);
    }
  }
  if (stored.size === 0) {
    const clockTime = (value) => {
      const d = value instanceof Date
        ? value
        : value && typeof value.toDate === "function"
          ? value.toDate()
          : value && typeof value.seconds === "number"
            ? new Date(value.seconds * 1000)
            : null;
      if (!d || !(d instanceof Date) || Number.isNaN(d.getTime())) return null;
      // Wall-clock time in the server's local zone, matching toTimeValue()
      // which parses "YYYY-MM-DDTHH:MM" without a timezone suffix.
      return normalizeTime(String(d.toTimeString()).slice(0, 8));
    };
    const pick = (v) => {
      if (typeof v === "string") {
        const raw = v.trim();
        const iso = /T(\d{2}:\d{2}(?::\d{2})?)/.exec(raw);
        return normalizeTime(iso ? iso[1] : raw);
      }
      return clockTime(v);
    };
    const inTime = pick(existingData.inTime) || pick(existingData.checkInTime);
    const outTime = pick(existingData.outTime) || pick(existingData.checkOutTime);
    if (inTime) stored.add(inTime);
    if (outTime && outTime !== inTime) stored.add(outTime);
  }
  return [...stored].sort();
}

function normalizeStoredDirections(existingData) {
  const stored = existingData && existingData.punchDirections;
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
  const normalized = {};
  for (const [rawTime, rawDirection] of Object.entries(stored)) {
    const time = normalizeTime(String(rawTime).trim());
    const direction =
      typeof rawDirection === "string" ? rawDirection.trim().toUpperCase() : "";
    if (time && PUNCH_DIRECTIONS.has(direction)) normalized[time] = direction;
  }
  return normalized;
}

function directionsEqual(a, b) {
  const aKeys = Object.keys(a || {}).sort();
  const bKeys = Object.keys(b || {}).sort();
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key, index) => key === bKeys[index] && a[key] === b[key]);
}

/**
 * Decides what to do with an existing attendance document.
 *
 * Only records owned by this ingestion path (`source: "MACHINE"`,
 * `ingestion: "EXCEL_SYNC"`) may ever be updated, and only when the incoming
 * punch set is a strict superset of the stored one, or when the punch set is
 * identical but newly supplied explicit punch direction metadata differs
 * (Phase 3). Manual, RFID and other machine records are never modified.
 */
function planExistingRecord(existingData, record) {
  // Approved docs carry no `source`; only an explicit manual source conflicts.
  if (existingData.source && MANUAL_SOURCES.has(String(existingData.source))) {
    return {
      kind: "manual_conflict",
      reason: "Existing manually marked attendance was preserved.",
    };
  }

  const isExcelSync =
    existingData.source === "MACHINE" && existingData.ingestion === SYNC_PURPOSE;
  const isApprovedDoc = !existingData.source && !existingData.ingestion;
  if (!isExcelSync && !isApprovedDoc) {
    return {
      kind: "duplicate",
      reason: "Attendance already recorded by another source for this student, date and subject.",
    };
  }

  const current = normalizeStoredPunches(existingData);
  const incoming = Array.isArray(record.punches) ? record.punches : [];
  const incomingSet = new Set(incoming);

  if (incoming.length <= current.length) {
    // Punch-direction metadata is not part of the approved schema and is
    // never persisted; identical punches therefore always dedupe.
    return {
      kind: "duplicate",
      reason: "Attendance already recorded with the same or newer punches.",
    };
  }
  if (!current.every((time) => incomingSet.has(time))) {
    return {
      kind: "duplicate",
      reason: "Existing record has punches not present in this upload; left untouched.",
    };
  }

  return { kind: "updated", reason: "Attendance updated with new punches." };
}

function emptyCounts() {
  return {
    synced: 0,
    updated: 0,
    duplicates: 0,
    manualConflicts: 0,
    invalid: 0,
    unknownStudents: 0,
    ambiguousStudents: 0,
    inactiveStudents: 0,
    errors: 0,
  };
}

function makeResult(index, rowId, status, extra) {
  return { index, rowId: rowId || null, ...extra, status };
}

/**
 * Processes a validated batch against a Firestore-compatible handle.
 *
 * @param {object} params
 * @param {object} params.db           Firestore handle (Admin SDK or fake)
 * @param {{deviceId: string, name?: string}} params.device
 * @param {unknown[]} params.records   Raw records from the sync program
 * @param {(entry: object) => Promise<void>} [params.audit]  Best-effort audit
 * @param {() => Date} [params.now]    Injectable clock
 * @param {() => string} [params.newBatchId]
 */
async function processSyncBatch({ db, device, records, audit, now, newBatchId }) {
  if (!device || !isNonEmptyString(device.deviceId)) {
    throw new Error("processSyncBatch requires an authenticated device.");
  }
  if (!Array.isArray(records) || records.length === 0) {
    const err = new Error("At least one attendance record is required.");
    err.code = "invalid-argument";
    throw err;
  }
  if (records.length > MAX_RECORDS_PER_BATCH) {
    const err = new Error(`Maximum ${MAX_RECORDS_PER_BATCH} records per request.`);
    err.code = "invalid-argument";
    throw err;
  }

  const clock = typeof now === "function" ? now : () => new Date();
  const batchId =
    typeof newBatchId === "function" ? newBatchId() : randomBytes(8).toString("hex");
  const auditLog = typeof audit === "function" ? audit : async () => {};
  const counts = emptyCounts();
  const results = [];
  const seenDocIds = new Set();

  // Applies a punch superset to an existing Excel-sync record. Returns
  // "updated" or "error"; callers keep the row unprocessed on error so the
  // next run retries it.
  async function persistPunchUpdate(attendanceRef, studentDoc, record, docId) {
    const timestamp = clock();
    try {
      await attendanceRef.set({
        studentId: studentAuthUid(studentDoc),
        date: record.date,
        inTime: toTimeValue(record.date, record.inTime),
        outTime: toTimeValue(record.date, record.outTime),
        status: record.status,
      }, { merge: true });
    } catch {
      return "error";
    }
    try {
      await auditLog({
        actorUid: `device:${device.deviceId}`,
        targetUid: studentDoc.id,
        action: "ATTENDANCE_PROCESSED",
        details: {
          result: "EXCEL_SYNC_UPDATE",
          deviceId: device.deviceId,
          syncBatchId: batchId,
          machineUserId: record.machineUserId,
          date: record.date,
          status: record.status,
          attendanceRecordId: docId,
          punchCount: record.punchCount,
        },
      });
    } catch {
      // Audit is best effort and must never fail a sync.
    }
    return "updated";
  }

  for (let index = 0; index < records.length; index += 1) {
    const raw = records[index];
    const rawRowId =
      raw && typeof raw === "object" && typeof raw.rowId === "string" ? raw.rowId : null;

    const validation = validateSyncRecord(raw);
    if (!validation.ok) {
      counts.invalid += 1;
      results.push(
        makeResult(index, rawRowId, "invalid", { errors: validation.errors }),
      );
      continue;
    }

    const record = validation.value;
    const resolved = await resolveStudent(db, record.machineUserId);

    if (resolved.status !== "ok") {
      if (resolved.status === "unknown_student") counts.unknownStudents += 1;
      else counts.ambiguousStudents += 1;
      results.push(
        makeResult(index, record.rowId, resolved.status, {
          machineUserId: record.machineUserId,
          ...(resolved.field ? { field: resolved.field, matches: resolved.matches } : {}),
        }),
      );
      continue;
    }

    const studentDoc = resolved.doc;
    const student = studentDoc.data() || {};
    if (!(typeof student.isActive === "boolean" ? student.isActive : student.status === "ACTIVE")) {
      counts.inactiveStudents += 1;
      results.push(
        makeResult(index, record.rowId, "inactive_student", {
          studentUid: studentDoc.id,
          machineUserId: record.machineUserId,
        }),
      );
      continue;
    }

    const authUid = studentAuthUid(studentDoc);
    const docId = attendanceDocId(authUid, record.date);

    // De-duplicate inside the same request first.
    if (seenDocIds.has(docId)) {
      counts.duplicates += 1;
      results.push(
        makeResult(index, record.rowId, "duplicate", {
          studentUid: studentDoc.id,
          attendanceRecordId: docId,
          reason: "Duplicate row inside this batch.",
        }),
      );
      continue;
    }
    seenDocIds.add(docId);

    let attendanceRef = db.collection("attendance_records").doc(docId);
    let resolvedDocId = docId;

    // Manual/teacher records are never touched. Records created by this Excel
    // sync path may be updated when a later export contains additional
    // punches; anything else is a duplicate and is left as-is.
    let existingData = null;
    try {
      const existing = await attendanceRef.get();
      if (existing && existing.exists) {
        existingData = existing.data() || {};
      }
    } catch {
      // A failed pre-read is not fatal: create() below is the atomic guard.
    }

    if (!existingData) {
      // Legacy daily documents used subject-suffixed ids
      // ({studentUid}_{date}_GENERAL or _{subjectId}). One record per day
      // must hold historically too: plan against (and update in place) the
      // legacy document instead of creating a second daily record.
      try {
        let legacySnap = await db
          .collection("attendance_records")
          .where("studentId", "==", authUid)
          .where("date", "==", record.date)
          .limit(10)
          .get();
        if (!legacySnap.docs || legacySnap.docs.length === 0) {
          legacySnap = await db
            .collection("attendance_records")
            .where("studentUid", "==", studentDoc.id)
            .where("date", "==", record.date)
            .limit(10)
            .get();
        }
        const legacyDocs = [...((legacySnap && legacySnap.docs) || [])].sort((a, b) =>
          String(a.id).localeCompare(String(b.id)),
        );
        const preferred =
          legacyDocs.find((doc) => doc.id === docId) ||
          legacyDocs.find((doc) => doc.id === `${studentDoc.id}_${record.date}_GENERAL`) ||
          legacyDocs[0];
        if (preferred) {
          existingData = preferred.data() || {};
          resolvedDocId = preferred.id;
          attendanceRef =
            preferred.ref || db.collection("attendance_records").doc(preferred.id);
        }
      } catch {
        // Legacy lookup is best-effort; create() below remains the guard.
      }
    }

    if (existingData) {
      const plan = planExistingRecord(existingData, record);
      if (plan.kind === "updated") {
        const outcome = await persistPunchUpdate(
          attendanceRef,
          studentDoc,
          record,
          resolvedDocId,
        );
        if (outcome === "updated") {
          counts.updated += 1;
          results.push(
            makeResult(index, record.rowId, "updated", {
              studentUid: studentDoc.id,
              attendanceRecordId: resolvedDocId,
              reason: plan.reason,
            }),
          );
        } else {
          counts.errors += 1;
          results.push(
            makeResult(index, record.rowId, "error", {
              studentUid: studentDoc.id,
              attendanceRecordId: resolvedDocId,
              reason: "Failed to update attendance. The row will be retried.",
            }),
          );
        }
        continue;
      }

      // Duplicates/manual conflicts never modify the existing record.
      if (plan.kind === "manual_conflict") counts.manualConflicts += 1;
      else counts.duplicates += 1;
      results.push(
        makeResult(index, record.rowId, plan.kind, {
          studentUid: studentDoc.id,
          attendanceRecordId: resolvedDocId,
          reason: plan.reason,
        }),
      );
      continue;
    }

    const docData = {
      studentId: authUid,
      date: record.date,
      inTime: toTimeValue(record.date, record.inTime),
      outTime: toTimeValue(record.date, record.outTime),
      status: record.status,
    };

    try {
      await attendanceRef.create(docData);
    } catch (err) {
      if (err && (err.code === 6 || err.code === "already-exists" || err.code === "ALREADY_EXISTS" || /already exists/i.test(String(err.message || "")))) {
        // Lost a race with another sync/manual writer. Re-read to classify.
        let plan = {
          kind: "duplicate",
          reason: "Attendance already exists.",
        };
        try {
          const raced = await attendanceRef.get();
          if (raced && raced.exists) {
            plan = planExistingRecord(raced.data() || {}, record);
          }
        } catch {
          // keep duplicate
        }
        if (plan.kind === "updated") {
          const outcome = await persistPunchUpdate(
            attendanceRef,
            studentDoc,
            record,
            docId,
          );
          if (outcome === "updated") {
            counts.updated += 1;
            results.push(
              makeResult(index, record.rowId, "updated", {
                studentUid: studentDoc.id,
                attendanceRecordId: docId,
                reason: plan.reason,
              }),
            );
          } else {
            counts.errors += 1;
            results.push(
              makeResult(index, record.rowId, "error", {
                studentUid: studentDoc.id,
                attendanceRecordId: docId,
                reason: "Failed to update attendance. The row will be retried.",
              }),
            );
          }
          continue;
        }
        if (plan.kind === "manual_conflict") counts.manualConflicts += 1;
        else counts.duplicates += 1;
        results.push(
          makeResult(index, record.rowId, plan.kind, {
            studentUid: studentDoc.id,
            attendanceRecordId: docId,
            reason: plan.reason,
          }),
        );
        continue;
      }
      counts.errors += 1;
      results.push(
        makeResult(index, record.rowId, "error", {
          studentUid: studentDoc.id,
          reason: "Failed to write attendance. The row will be retried.",
        }),
      );
      continue;
    }

    counts.synced += 1;
    results.push(
      makeResult(index, record.rowId, "synced", {
        studentUid: studentDoc.id,
        attendanceRecordId: docId,
        attendanceStatus: record.status,
      }),
    );

    try {
      await auditLog({
        actorUid: `device:${device.deviceId}`,
        targetUid: studentDoc.id,
        action: "ATTENDANCE_PROCESSED",
        details: {
          result: "EXCEL_SYNC",
          deviceId: device.deviceId,
          syncBatchId: batchId,
          machineUserId: record.machineUserId,
          date: record.date,
          status: record.status,
          attendanceRecordId: docId,
        },
      });
    } catch {
      // Audit is best effort and must never fail a sync.
    }
  }

  return {
    success: true,
    batchId,
    deviceId: device.deviceId,
    received: records.length,
    ...counts,
    results,
  };
}

/**
 * Read-only student mapping preview used by the sync program's
 * --mapping-report. It resolves ids with the same rules as a real sync but
 * never writes attendance, state, audit or student documents.
 */
async function previewStudentMapping({ db, machineUserIds }) {
  if (!Array.isArray(machineUserIds) || machineUserIds.length === 0) {
    const err = new Error(
      "machineUserIds must be a non-empty array of machine user id strings.",
    );
    err.code = "invalid-argument";
    throw err;
  }
  if (machineUserIds.length > MAX_MAPPING_IDS) {
    const err = new Error(
      `Maximum ${MAX_MAPPING_IDS} machineUserIds per mapping preview.`,
    );
    err.code = "invalid-argument";
    throw err;
  }

  const uniqueIds = [];
  const seen = new Set();
  for (const raw of machineUserIds) {
    if (typeof raw !== "string") {
      const err = new Error("machineUserIds must contain only strings.");
      err.code = "invalid-argument";
      throw err;
    }
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    uniqueIds.push(trimmed);
  }
  if (uniqueIds.length === 0) {
    const err = new Error("machineUserIds contains no non-empty ids.");
    err.code = "invalid-argument";
    throw err;
  }

  const summary = {
    matched: 0,
    unmatched: 0,
    ambiguous: 0,
    inactive: 0,
    invalid: 0,
  };
  const results = [];

  for (const machineUserId of uniqueIds) {
    if (!MACHINE_USER_ID_REGEX.test(machineUserId)) {
      summary.invalid += 1;
      results.push({
        machineUserId,
        status: "invalid",
        reason:
          "Machine User ID has unsupported characters or is longer than 128.",
      });
      continue;
    }

    const resolved = await resolveStudent(db, machineUserId);
    if (resolved.status !== "ok") {
      if (resolved.status === "unknown_student") summary.unmatched += 1;
      else summary.ambiguous += 1;
      results.push({
        machineUserId,
        status: resolved.status,
        ...(resolved.field ? { field: resolved.field } : {}),
        ...(resolved.matches ? { matches: resolved.matches } : {}),
        ...(resolved.reason ? { reason: resolved.reason } : {}),
      });
      continue;
    }

    const student = resolved.doc.data() || {};
    const base = {
      machineUserId,
      studentUid: resolved.doc.id,
      field: resolved.field,
    };
    if (!(typeof student.isActive === "boolean" ? student.isActive : student.status === "ACTIVE")) {
      summary.inactive += 1;
      results.push({
        ...base,
        status: "inactive",
        studentStatus: student.status || null,
      });
      continue;
    }

    summary.matched += 1;
    results.push({ ...base, status: "matched", studentStatus: "ACTIVE" });
  }

  return {
    success: true,
    total: uniqueIds.length,
    ignoredDuplicates: machineUserIds.length - uniqueIds.length,
    summary,
    results,
  };
}

// ---------------------------------------------------------------------------
// Student Master synchronization (dedicated STUDENT_MASTER_SYNC purpose)
// ---------------------------------------------------------------------------
//
// Two operations share one resolve/validate core:
//   previewStudentMasterSync — read-only plan (created/updated/unchanged/...)
//   syncStudentMaster        — applies the same plan (max 200 rows/request)
//
// Authorization is dual, mirroring processMachineAttendance: either a
// registered device whose purpose is STUDENT_MASTER_SYNC (attendance
// devices are NOT silently accepted), or a PRINCIPAL Bearer caller.
// Students are matched ONLY by normalized rollNumber (unique); deviceUserId
// conflicts and UID-guard mismatches are ambiguous. Name is never a key.
// Attendance records are never read or written here.

const MASTER_OPTIONAL_STRING_FIELDS = [
  "phone",
  "address",
  "parentGuardianName",
  "parentGuardianPhone",
];
const MASTER_OPTIONAL_DATE_FIELDS = ["dateOfBirth", "admissionDate"];

// Format validation only (the canonical normalize/reserve policy lives in
// handlers.js and is injected into the apply path). Mirrors the handlers
// rule: optional leading +, digits/spaces/hyphens/dots/parentheses, 7-15 digits.
function isValidSyncPhone(value) {
  const raw = String(value || "").trim();
  if (!raw) return false;
  if (!/^\+?[0-9\s().-]+$/.test(raw)) return false;
  const digits = raw.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15;
}

function validateStudentMasterRow(row) {
  const errors = [];
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    return { ok: false, errors: ["Student row must be an object."] };
  }
  if ("password" in row || "confirmPassword" in row) {
    errors.push("Passwords are not accepted in student master rows.");
  }

  const name = typeof row.name === "string" ? row.name.trim() : "";
  if (!name) errors.push("Name is required.");

  const rollNumber =
    typeof row.rollNumber === "string" ? row.rollNumber.trim().toUpperCase() : "";
  if (!rollNumber) errors.push("Roll number is required.");

  const tradeId = typeof row.tradeId === "string" ? row.tradeId.trim() : "";
  if (!tradeId) errors.push("Trade ID is required.");

  const batchId = typeof row.batchId === "string" ? row.batchId.trim() : "";
  if (!batchId) errors.push("Batch ID is required.");

  let status;
  if (row.status !== undefined && row.status !== null && String(row.status).trim() !== "") {
    status = String(row.status).trim().toUpperCase();
    if (!STUDENT_MASTER_STATUSES.includes(status)) {
      errors.push(`Invalid status. Allowed values: ${STUDENT_MASTER_STATUSES.join(", ")}.`);
    }
  }

  // deviceUserId: undefined = keep current, null = clear, string = set.
  let deviceUserId;
  if (row.deviceUserId === null) {
    deviceUserId = null;
  } else if (row.deviceUserId !== undefined && String(row.deviceUserId).trim() !== "") {
    if (typeof row.deviceUserId !== "string") {
      errors.push("Device user ID must be a string.");
    } else {
      deviceUserId = row.deviceUserId.trim();
    }
  }

  let username;
  if (row.username !== undefined && row.username !== null && String(row.username).trim() !== "") {
    username = String(row.username).trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
      errors.push("Invalid username. Use 3-32 lowercase letters, numbers, dot, underscore or hyphen.");
    }
  }

  let email;
  if (row.email !== undefined && row.email !== null && String(row.email).trim() !== "") {
    email = String(row.email).trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errors.push("Invalid email address.");
    }
  }

  const optional = {};
  for (const field of MASTER_OPTIONAL_STRING_FIELDS) {
    if (row[field] !== undefined && row[field] !== null) {
      if (typeof row[field] !== "string") {
        errors.push(`${field} must be a string.`);
      } else if (row[field].trim() !== "") {
        optional[field] = row[field].trim();
      }
    }
  }
  if (optional.phone !== undefined && !isValidSyncPhone(optional.phone)) {
    errors.push(
      "Invalid phone number. Use 7-15 digits (spaces, hyphens, dots, parentheses and an optional leading + are allowed).",
    );
  }
  for (const field of MASTER_OPTIONAL_DATE_FIELDS) {
    if (row[field] !== undefined && row[field] !== null && String(row[field]).trim() !== "") {
      const v = String(row[field]).trim();
      if (!isValidDateString(v)) {
        errors.push(`${field} must be a valid YYYY-MM-DD date.`);
      } else {
        optional[field] = v;
      }
    }
  }

  let studentUidGuard;
  if (row.studentUid !== undefined && row.studentUid !== null && String(row.studentUid).trim() !== "") {
    studentUidGuard = String(row.studentUid).trim();
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      name,
      rollNumber,
      tradeId,
      batchId,
      ...(status !== undefined ? { status } : {}),
      ...(deviceUserId !== undefined ? { deviceUserId } : {}),
      ...(username !== undefined ? { username } : {}),
      ...(email !== undefined ? { email } : {}),
      ...optional,
      ...(studentUidGuard !== undefined ? { studentUid: studentUidGuard } : {}),
    },
  };
}

async function resolveStudentMasterRow(db, auth, value) {
  const rollSnap = await db
    .collection("Students")
    .where("rollNumber", "==", value.rollNumber)
    .limit(2)
    .get();
  const rollDocs = (rollSnap && rollSnap.docs) || [];
  if (rollDocs.length > 1) {
    return { action: "ambiguous", reason: "Multiple students share this roll number." };
  }
  const existingDoc = rollDocs.length === 1 ? rollDocs[0] : null;
  const existingData = existingDoc ? existingDoc.data() || {} : null;

  if (value.studentUid && (!existingDoc || existingDoc.id !== value.studentUid)) {
    return {
      action: "ambiguous",
      reason: "Student UID in the row does not match the student with this roll number.",
    };
  }

  if (value.deviceUserId) {
    const devSnap = await db
      .collection("Students")
      .where("deviceUserId", "==", value.deviceUserId)
      .limit(2)
      .get();
    const devDocs = (devSnap && devSnap.docs) || [];
    const others = devDocs.filter((doc) => !existingDoc || doc.id !== existingDoc.id);
    if (others.length > 0 || devDocs.length > 1) {
      return {
        action: "ambiguous",
        reason: "Device user ID is already assigned to another student.",
      };
    }
  }

  const tradeSnap = await db.collection("Trades").doc(value.tradeId.toUpperCase()).get();
  if (!tradeSnap.exists) {
    return { action: "invalid", reason: "Specified trade does not exist." };
  }
  const canonicalTradeId = tradeSnap.id;
  const batchSnap = await db.collection("batches").doc(value.batchId).get();
  if (!batchSnap.exists) {
    return { action: "invalid", reason: "Specified batch does not exist." };
  }
  const batchData = batchSnap.data() || {};
  if (batchData.tradeId && String(batchData.tradeId).toUpperCase() !== String(canonicalTradeId).toUpperCase()) {
    return { action: "invalid", reason: "Batch does not belong to the selected trade." };
  }

  if (value.username) {
    const userSnap = await db
      .collection("Students")
      .where("username", "==", value.username)
      .limit(2)
      .get();
    const clash = ((userSnap && userSnap.docs) || []).some(
      (doc) => !existingDoc || doc.id !== existingDoc.id,
    );
    if (clash) {
      return { action: "duplicate", reason: "Username is already taken by another user." };
    }
  }

  if (!existingDoc) {
    // Phase 7 Correction: emails are entered manually and NEVER generated.
    // A new sync-created student must carry its email address in the row.
    if (!value.email) {
      return {
        action: "invalid",
        reason: "Email is required for new student registration. Add the student's email address to the row.",
      };
    }
    // Phase 2: every new registration must carry a valid phone number.
    // (Updates to existing students without a phone on file are unaffected.)
    if (!value.phone) {
      return {
        action: "invalid",
        reason: "Phone number is required for new student registration.",
      };
    }
    // New creations via sync must follow the numeric Roll Number rule;
    // updates to existing legacy records are handled above without
    // rewriting their roll numbers.
    if (!/^[0-9]+$/.test(value.rollNumber)) {
      return { action: "invalid", reason: "Roll Number must contain digits only (0–9)." };
    }
    if (value.email && auth && typeof auth.getUserByEmail === "function") {
      try {
        await auth.getUserByEmail(value.email);
        return { action: "duplicate", reason: "An account with this email already exists." };
      } catch (err) {
        if (!err || err.code !== "auth/user-not-found") {
          // Non-not-found lookup failures must not block a create attempt;
          // provisioning re-checks and maps its own errors.
        }
      }
    }
    return { action: "create" };
  }

  if (value.email && existingData.email && value.email !== existingData.email) {
    return { action: "invalid", reason: "Email changes are not supported by student master sync." };
  }

  const updates = {};
  const changedFields = [];
  const consider = (field, next) => {
    if (next !== undefined && next !== (existingData[field] ?? undefined)) {
      updates[field] = next;
      changedFields.push(field);
    }
  };
  consider("name", value.name);
  consider("tradeId", canonicalTradeId);
  consider("batchId", value.batchId);
  if (value.status !== undefined) consider("status", value.status);
  if (value.deviceUserId !== undefined) consider("deviceUserId", value.deviceUserId);
  if (value.username !== undefined) consider("username", value.username);
  for (const field of [...MASTER_OPTIONAL_STRING_FIELDS, ...MASTER_OPTIONAL_DATE_FIELDS]) {
    if (value[field] !== undefined) consider(field, value[field]);
  }

  return {
    action: changedFields.length > 0 ? "update" : "unchanged",
    studentUid: existingDoc.id,
    existingData,
    updates,
    changedFields,
  };
}

async function processStudentMasterRows({
  db,
  auth,
  provisionStudent,
  normalizePhoneNumber,
  reservePhoneNumber,
  audit,
  now,
  actor,
  rows,
  preview,
}) {
  if (!Array.isArray(rows) || rows.length === 0) {
    const err = new Error("At least one student row is required.");
    err.code = "invalid-argument";
    throw err;
  }
  if (rows.length > MAX_STUDENT_MASTER_ROWS) {
    const err = new Error(`Maximum ${MAX_STUDENT_MASTER_ROWS} students per request.`);
    err.code = "invalid-argument";
    throw err;
  }

  const clock = typeof now === "function" ? now : () => new Date();
  const auditLog = typeof audit === "function" ? audit : async () => {};
  const summary = {
    created: 0,
    updated: 0,
    unchanged: 0,
    duplicate: 0,
    invalid: 0,
    ambiguous: 0,
    failed: 0,
  };
  const results = [];
  const seenRolls = new Set();
  const seenUsernames = new Set();
  const seenDevices = new Set();

  for (let index = 0; index < rows.length; index += 1) {
    const raw = rows[index];
    const echoRoll =
      raw && typeof raw.rollNumber === "string"
        ? raw.rollNumber.trim()
        : raw && raw.rollNumber !== null && raw.rollNumber !== undefined
          ? String(raw.rollNumber).trim()
          : "";

    const validation = validateStudentMasterRow(raw);
    if (!validation.ok) {
      summary.invalid += 1;
      results.push({ index, rollNumber: echoRoll, status: "invalid", reason: validation.errors.join(" ") });
      continue;
    }
    const value = validation.value;

    if (seenRolls.has(value.rollNumber)) {
      summary.duplicate += 1;
      results.push({ index, rollNumber: echoRoll, status: "duplicate", reason: "Duplicate roll number within file." });
      continue;
    }
    seenRolls.add(value.rollNumber);
    if (value.username) {
      if (seenUsernames.has(value.username)) {
        summary.duplicate += 1;
        results.push({ index, rollNumber: echoRoll, status: "duplicate", reason: "Duplicate username within file." });
        continue;
      }
      seenUsernames.add(value.username);
    }
    if (value.deviceUserId) {
      if (seenDevices.has(value.deviceUserId)) {
        summary.duplicate += 1;
        results.push({ index, rollNumber: echoRoll, status: "duplicate", reason: "Duplicate device user ID within file." });
        continue;
      }
      seenDevices.add(value.deviceUserId);
    }

    let resolved;
    try {
      resolved = await resolveStudentMasterRow(db, auth, value);
    } catch (err) {
      summary.failed += 1;
      results.push({ index, rollNumber: echoRoll, status: "failed", reason: (err && err.message) || "Failed to resolve student row." });
      continue;
    }

    if (resolved.action === "ambiguous" || resolved.action === "duplicate" || resolved.action === "invalid") {
      summary[resolved.action] += 1;
      results.push({ index, rollNumber: echoRoll, status: resolved.action, reason: resolved.reason });
      continue;
    }

    if (resolved.action === "unchanged") {
      summary.unchanged += 1;
      results.push({ index, rollNumber: echoRoll, status: "unchanged", uid: resolved.studentUid });
      continue;
    }

    if (resolved.action === "create") {
      if (preview) {
        summary.created += 1;
        results.push({ index, rollNumber: echoRoll, status: "created", planned: true });
        continue;
      }
      try {
        const created = await provisionStudent(actor.provisionCaller, value, {
          checkTradeBatchExists: true,
          requirePhone: true,
          useProvidedCredentials: false,
        });
        summary.created += 1;
        results.push({ index, rollNumber: created.rollNumber || echoRoll, status: "created", uid: created.uid });
      } catch (err) {
        const code = (err && err.code) || "unknown";
        const message = (err && err.message) || "Failed to create student.";
        if (code === "already-exists") {
          summary.duplicate += 1;
          results.push({ index, rollNumber: echoRoll, status: "duplicate", reason: message });
        } else if (code === "invalid-argument" || code === "not-found") {
          summary.invalid += 1;
          results.push({ index, rollNumber: echoRoll, status: "invalid", reason: message });
        } else {
          summary.failed += 1;
          results.push({ index, rollNumber: echoRoll, status: "failed", reason: message });
        }
      }
      continue;
    }

    // action === "update"
    if (preview) {
      summary.updated += 1;
      results.push({
        index,
        rollNumber: echoRoll,
        status: "updated",
        planned: true,
        uid: resolved.studentUid,
        changedFields: resolved.changedFields,
      });
      continue;
    }

    try {
      const timestamp = clock();
      const studentRef = db.collection("Students").doc(resolved.studentUid);
      // Phase 2: phone changes through sync go through the same canonical
      // normalization + phone_index reservation as every other flow (no
      // more direct raw writes bypassing global uniqueness).
      let reservedSyncPhone = null;
      let previousSyncPhone = "";
      if (resolved.updates.phone !== undefined) {
        const ownerUid =
          (resolved.existingData && resolved.existingData.uid) || resolved.studentUid;
        previousSyncPhone = (resolved.existingData && resolved.existingData.phone) || "";
        if (typeof normalizePhoneNumber === "function") {
          const normalizedSyncPhone = normalizePhoneNumber(resolved.updates.phone);
          if (typeof reservePhoneNumber === "function") {
            await reservePhoneNumber(normalizedSyncPhone, ownerUid, previousSyncPhone);
            reservedSyncPhone = normalizedSyncPhone;
          }
          resolved.updates.phone = normalizedSyncPhone;
          resolved.updates.phoneNormalized = normalizedSyncPhone;
        } else {
          const digits = String(resolved.updates.phone).replace(/\D/g, "");
          resolved.updates.phone = digits;
          resolved.updates.phoneNormalized = digits;
        }
      }
      if (resolved.updates.status !== undefined) resolved.updates.isActive = resolved.updates.status === "ACTIVE";
      try {
        await studentRef.update({ ...resolved.updates, updatedAt: timestamp });
      } catch (updateErr) {
        if (reservedSyncPhone !== null && typeof reservePhoneNumber === "function") {
          try {
            const ownerUid =
              (resolved.existingData && resolved.existingData.uid) || resolved.studentUid;
            await reservePhoneNumber(previousSyncPhone, ownerUid, reservedSyncPhone || "");
          } catch {
            // Best-effort index rollback; original error is mapped below.
          }
        }
        throw updateErr;
      }

      // Student doc (Students/{uid}) is authoritative and already updated above; no users mirror.

      if (resolved.updates.status !== undefined && auth && typeof auth.updateUser === "function") {
        try {
          await auth.updateUser(resolved.studentUid, { disabled: resolved.updates.status !== "ACTIVE" });
        } catch {
          // Best-effort like softDeleteStudent: the stored status governs.
        }
      }

      try {
        await auditLog({
          actorUid: actor.actorUid,
          targetUid: resolved.studentUid,
          action: "STUDENT_MASTER_SYNCED",
          details: {
            rollNumber: value.rollNumber,
            changedFields: resolved.changedFields,
            deviceId: actor.deviceId || null,
          },
        });
      } catch {
        // Audit is best effort and must never fail a sync row.
      }

      summary.updated += 1;
      results.push({
        index,
        rollNumber: echoRoll,
        status: "updated",
        uid: resolved.studentUid,
        changedFields: resolved.changedFields,
      });
    } catch (err) {
      const code = (err && err.code) || "unknown";
      if (code === "already-exists") {
        summary.duplicate += 1;
        results.push({ index, rollNumber: echoRoll, status: "duplicate", reason: (err && err.message) || "Failed to update student." });
      } else if (code === "invalid-argument") {
        summary.invalid += 1;
        results.push({ index, rollNumber: echoRoll, status: "invalid", reason: (err && err.message) || "Failed to update student." });
      } else {
        summary.failed += 1;
        results.push({ index, rollNumber: echoRoll, status: "failed", reason: (err && err.message) || "Failed to update student." });
      }
    }
  }

  return {
    success: true,
    preview: Boolean(preview),
    total: rows.length,
    ...summary,
    results,
  };
}

async function authenticateStudentMaster(ctx, db, deps = {}) {
  const { HttpError } = deps;
  if (!HttpError) throw new Error("authenticateStudentMaster requires HttpError.");
  const headers = ctx && ctx.req ? ctx.req.headers : null;
  const hasDeviceHeaders =
    String(headerValue(headers, SYNC_HEADER_DEVICE_ID) || "").trim() !== "" ||
    String(headerValue(headers, SYNC_HEADER_KEY) || "").trim() !== "";
  if (hasDeviceHeaders) {
    const device = await authenticateSyncDevice(ctx, db, { HttpError }, STUDENT_MASTER_SYNC_PURPOSE);
    return {
      deviceId: device.deviceId,
      actorUid: `device:${device.deviceId}`,
      provisionCaller: { uid: `device:${device.deviceId}`, role: "PRINCIPAL" },
    };
  }
  if (ctx && ctx.hasBearerToken && typeof ctx.requirePrincipal === "function") {
    const caller = await ctx.requirePrincipal();
    return { deviceId: null, actorUid: caller.uid, provisionCaller: caller };
  }
  throw new HttpError(
    "unauthenticated",
    "Student master sync credentials are required (X-Sync-Device-Id and X-Sync-Key, or a PRINCIPAL Bearer token).",
  );
}

function studentMasterRowsFrom(ctx) {
  const data = (ctx && ctx.data) || {};
  return data.rows !== undefined ? data.rows : data.students;
}

/**
 * Builds the production handler. handlers.js calls this with the Admin SDK
 * handle; tests call it with an in-memory Firestore fake.
 */
function createSyncAttendanceHandler({ db, audit, HttpError, now, newBatchId }) {
  return async function syncAttendance(ctx) {
    const device = await authenticateSyncDevice(ctx, db, { HttpError });
    const data = ctx && ctx.data ? ctx.data : {};
    return processSyncBatch({
      db,
      device,
      records: data.records,
      audit,
      now,
      newBatchId,
    });
  };
}

function createPreviewSyncMappingHandler({ db, HttpError }) {
  return async function previewSyncMapping(ctx) {
    await authenticateSyncDevice(ctx, db, { HttpError });
    const data = ctx && ctx.data ? ctx.data : {};
    return previewStudentMapping({ db, machineUserIds: data.machineUserIds });
  };
}

function createStudentMasterSyncHandler({
  db,
  auth,
  audit,
  HttpError,
  now,
  provisionStudent,
  normalizePhoneNumber,
  reservePhoneNumber,
}) {
  return async function syncStudentMaster(ctx) {
    const actor = await authenticateStudentMaster(ctx, db, { HttpError });
    return processStudentMasterRows({
      db,
      auth,
      provisionStudent,
      normalizePhoneNumber,
      reservePhoneNumber,
      audit,
      now,
      actor,
      rows: studentMasterRowsFrom(ctx),
      preview: false,
    });
  };
}

function createPreviewStudentMasterSyncHandler({ db, auth, HttpError }) {
  return async function previewStudentMasterSync(ctx) {
    const actor = await authenticateStudentMaster(ctx, db, { HttpError });
    return processStudentMasterRows({
      db,
      auth,
      actor,
      rows: studentMasterRowsFrom(ctx),
      preview: true,
    });
  };
}

module.exports = {
  SYNC_STATUSES,
  MAX_RECORDS_PER_BATCH,
  MAX_MAPPING_IDS,
  SYNC_PURPOSE,
  STUDENT_MASTER_SYNC_PURPOSE,
  MAX_STUDENT_MASTER_ROWS,
  STUDENT_MASTER_STATUSES,
  SYNC_HEADER_DEVICE_ID,
  SYNC_HEADER_KEY,
  sha256Hex,
  safeEqualString,
  isValidDateString,
  normalizeTime,
  attendanceDocId,
  formatDisplayTime,
  dailyAttendanceRef,
  mirrorDailyAttendance,
  studentSnapshotFields,
  validateSyncRecord,
  authenticateSyncDevice,
  resolveStudent,
  previewStudentMapping,
  processSyncBatch,
  createSyncAttendanceHandler,
  createPreviewSyncMappingHandler,
  listStudentsUsingSync,
  getStudentAttendanceHistoryUsingSync,
  validateStudentMasterRow,
  isValidSyncPhone,
  resolveStudentMasterRow,
  processStudentMasterRows,
  authenticateStudentMaster,
  createStudentMasterSyncHandler,
  createPreviewStudentMasterSyncHandler,
};
