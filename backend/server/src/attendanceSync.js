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
async function authenticateSyncDevice(ctx, db, deps = {}) {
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
  if (purpose !== SYNC_PURPOSE) {
    throw new HttpError("permission-denied", "This device is not authorized to sync attendance.");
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

// ---------------------------------------------------------------------------
// Student mapping
// ---------------------------------------------------------------------------

async function findStudents(db, field, value) {
  const snapshot = await db
    .collection("students")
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
    const inTime =
      typeof existingData.checkInTime === "string"
        ? normalizeTime(existingData.checkInTime.trim())
        : null;
    const outTime =
      typeof existingData.checkOutTime === "string"
        ? normalizeTime(existingData.checkOutTime.trim())
        : null;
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
  if (MANUAL_SOURCES.has(String(existingData.source || ""))) {
    return {
      kind: "manual_conflict",
      reason: "Existing manually marked attendance was preserved.",
    };
  }

  const isExcelSync =
    existingData.source === "MACHINE" && existingData.ingestion === SYNC_PURPOSE;
  if (!isExcelSync) {
    return {
      kind: "duplicate",
      reason: "Attendance already recorded by another source for this student, date and subject.",
    };
  }

  const current = normalizeStoredPunches(existingData);
  const incoming = Array.isArray(record.punches) ? record.punches : [];
  const incomingSet = new Set(incoming);

  if (incoming.length <= current.length) {
    // Phase 3: identical punches may still carry newly supplied explicit
    // IN/OUT metadata. Update only that metadata; never downgrade punches.
    const samePunches =
      incoming.length === current.length &&
      current.every((time) => incomingSet.has(time));
    if (
      samePunches &&
      record.punchDirections &&
      Object.keys(record.punchDirections).length > 0 &&
      !directionsEqual(
        normalizeStoredDirections(existingData),
        record.punchDirections,
      )
    ) {
      return {
        kind: "updated",
        reason: "Attendance updated with punch direction metadata.",
      };
    }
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
      await attendanceRef.update({
        ...studentSnapshotFields(studentDoc.data() || {}),
        checkInTime: record.inTime,
        checkOutTime: record.outTime,
        punches: record.punches,
        punchCount: record.punchCount,
        ...(record.punchDirections
          ? { punchDirections: record.punchDirections }
          : {}),
        status: record.status,
        machineUserId: record.machineUserId,
        deviceId: device.deviceId,
        syncBatchId: batchId,
        updatedAt: timestamp,
      });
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
    if (student.status !== "ACTIVE") {
      counts.inactiveStudents += 1;
      results.push(
        makeResult(index, record.rowId, "inactive_student", {
          studentUid: studentDoc.id,
          machineUserId: record.machineUserId,
        }),
      );
      continue;
    }

    const docId = attendanceDocId(studentDoc.id, record.date);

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
        const legacySnap = await db
          .collection("attendance_records")
          .where("studentUid", "==", studentDoc.id)
          .where("date", "==", record.date)
          .limit(10)
          .get();
        const legacyDocs = [...((legacySnap && legacySnap.docs) || [])].sort((a, b) =>
          String(a.id).localeCompare(String(b.id)),
        );
        const preferred =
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

    const timestamp = clock();
    const docData = {
      studentUid: studentDoc.id,
      ...studentSnapshotFields(student),
      machineUserId: record.machineUserId,
      date: record.date,
      subjectId: record.subjectId,
      status: record.status,
      markedBy: `device:${device.deviceId}`,
      source: "MACHINE",
      ingestion: SYNC_PURPOSE,
      deviceId: device.deviceId,
      syncBatchId: batchId,
      checkInTime: record.inTime,
      checkOutTime: record.outTime,
      punches: record.punches,
      punchCount: record.punchCount,
      ...(record.punchDirections
        ? { punchDirections: record.punchDirections }
        : {}),
      classGroupId:
        student.classGroupId !== undefined && student.classGroupId !== null
          ? student.classGroupId
          : student.batchId !== undefined && student.batchId !== null
            ? student.batchId
            : null,
      notes: null,
      createdAt: timestamp,
      updatedAt: timestamp,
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
    if (student.status !== "ACTIVE") {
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

module.exports = {
  SYNC_STATUSES,
  MAX_RECORDS_PER_BATCH,
  MAX_MAPPING_IDS,
  SYNC_PURPOSE,
  SYNC_HEADER_DEVICE_ID,
  SYNC_HEADER_KEY,
  sha256Hex,
  safeEqualString,
  isValidDateString,
  normalizeTime,
  attendanceDocId,
  studentSnapshotFields,
  validateSyncRecord,
  authenticateSyncDevice,
  resolveStudent,
  previewStudentMapping,
  processSyncBatch,
  createSyncAttendanceHandler,
  createPreviewSyncMappingHandler,
};
