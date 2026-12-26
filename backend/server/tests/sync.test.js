"use strict";

/**
 * Tests for the Excel/eSSL attendance sync endpoint.
 *
 * The real processor (validate -> map student -> preserve manual -> atomic
 * create -> audit) runs against an in-memory Firestore-compatible fake, so no
 * emulator, credentials or production data are involved. The fake implements
 * only the operations the sync code uses: collection/doc/get/create,
 * where(field == value).limit(n).get(), and create() already-exists semantics.
 */

process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

const { HttpError } = require("../src/authz");
const {
  createSyncAttendanceHandler,
  createPreviewSyncMappingHandler,
  createStudentMasterSyncHandler,
  createPreviewStudentMasterSyncHandler,
  previewStudentMapping,
  processSyncBatch,
  authenticateSyncDevice,
  listStudentsUsingSync,
  getStudentAttendanceHistoryUsingSync,
  resolveStudent,
  validateSyncRecord,
  sha256Hex,
  attendanceDocId,
  formatDisplayTime,
  MAX_RECORDS_PER_BATCH,
} = require("../src/attendanceSync");

// ---------------------------------------------------------------------------
// Minimal in-memory Firestore fake
// ---------------------------------------------------------------------------

function clone(value) {
  if (value instanceof Date) return new Date(value.getTime());
  return structuredClone(value);
}

class FakeDocRef {
  constructor(store, id, db, path) {
    this.store = store;
    this.id = id;
    this.db = db;
    this.path = path || id;
  }

  collection(sub) {
    const subPath = `${this.path}/${sub}`;
    return new FakeCollection(this.db._store(subPath), this.db, subPath);
  }

  async get() {
    const exists = this.store.docs.has(this.id);
    return {
      id: this.id,
      exists,
      data: () => (exists ? clone(this.store.docs.get(this.id)) : undefined),
      ref: this,
    };
  }

  async create(data) {
    if (this.store.docs.has(this.id)) {
      const err = new Error(`Document already exists: ${this.id}`);
      err.code = 6;
      throw err;
    }
    this.store.docs.set(this.id, clone(data));
  }

  async set(data, options) {
    if (options && options.merge && this.store.docs.has(this.id)) {
      this.store.docs.set(this.id, clone({ ...this.store.docs.get(this.id), ...data }));
    } else {
      this.store.docs.set(this.id, clone(data));
    }
  }

  async update(data) {
    if (!this.store.docs.has(this.id)) {
      const err = new Error(`Document not found: ${this.id}`);
      err.code = 5;
      throw err;
    }
    const current = this.store.docs.get(this.id);
    this.store.docs.set(this.id, clone({ ...current, ...data }));
  }
}

class FakeQuery {
  constructor(store, filters, max, db, path) {
    this.store = store;
    this.filters = filters;
    this.max = max;
    this.db = db;
    this.path = path || "";
  }

  where(field, op, value) {
    assert.equal(op, "==", "fake supports only equality filters");
    return new FakeQuery(this.store, [...this.filters, { field, value }], this.max, this.db, this.path);
  }

  limit(n) {
    return new FakeQuery(this.store, this.filters, n, this.db, this.path);
  }

  async get() {
    const docs = [];
    for (const [id, data] of this.store.docs.entries()) {
      const matches = this.filters.every(({ field, value }) => data[field] === value);
      if (!matches) continue;
      docs.push({
        id,
        exists: true,
        data: () => clone(data),
        ref: new FakeDocRef(this.store, id, this.db, `${this.path}/${id}`),
      });
      if (this.max && docs.length >= this.max) break;
    }
    return {
      empty: docs.length === 0,
      size: docs.length,
      docs,
    };
  }
}

class FakeCollection {
  constructor(store, db, path) {
    this.store = store;
    this.db = db;
    this.path = path || "";
  }

  doc(id) {
    return new FakeDocRef(this.store, id, this.db, `${this.path}/${id}`);
  }

  where(field, op, value) {
    return new FakeQuery(this.store, [{ field, value }], null, this.db, this.path);
  }

  async get() {
    return new FakeQuery(this.store, [], null, this.db, this.path).get();
  }
}

class FakeDb {
  constructor() {
    this.collections = new Map();
  }

  _store(path) {
    if (!this.collections.has(path)) {
      this.collections.set(path, { docs: new Map() });
    }
    return this.collections.get(path);
  }

  collection(name) {
    return new FakeCollection(this._store(name), this, name);
  }

  seed(name, id, data) {
    this.collection(name).doc(id).set(data);
  }

  read(name, id) {
    const collection = this.collections.get(name);
    if (!collection || !collection.docs.has(id)) return undefined;
    return clone(collection.docs.get(id));
  }
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const DEVICE_ID = "sync-pc-1";
const DEVICE_KEY = "test-sync-key-not-a-real-secret";
const KEY_HASH = sha256Hex(DEVICE_KEY);

const STUDENT_A = "studentA0001";
const STUDENT_B = "studentB0002";
const STUDENT_INACTIVE = "studentInactive3";

function localHMS(d) { const p2 = (n) => String(n).padStart(2, "0"); return `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`; }
function localHM(d) { return localHMS(d).slice(0, 5); }

function seedBase(db) {
  db.seed("device_registrations", DEVICE_ID, {
    name: "College Attendance PC",
    isActive: true,
    purpose: "EXCEL_SYNC",
    deviceKeyHash: KEY_HASH,
  });

  db.seed("Students", STUDENT_A, {
    uid: STUDENT_A,
    name: "Aarav Sharma",
    rollNumber: "ITI2024001",
    deviceUserId: "ESSL-1001",
    tradeId: "RACS",
    batchId: "BATCH-1",
    classGroupId: "BATCH-1",
    status: "ACTIVE",
    isActive: true,
  });

  db.seed("Students", STUDENT_B, {
    uid: STUDENT_B,
    name: "Diya Patel",
    rollNumber: "ITI2024002",
    deviceUserId: null,
    tradeId: "FITS",
    batchId: "BATCH-2",
    classGroupId: "BATCH-2",
    status: "ACTIVE",
    isActive: true,
  });

  db.seed("Students", STUDENT_INACTIVE, {
    uid: STUDENT_INACTIVE,
    name: "Inactive Student",
    rollNumber: "ITI2099",
    deviceUserId: "ESSL-2000",
    status: "INACTIVE",
    isActive: false,
  });
}

function makeCtx({ deviceId, key, records }) {
  return {
    req: { headers: { "x-sync-device-id": deviceId, "x-sync-key": key } },
    data: { records },
    hasBearerToken: false,
  };
}

async function run(handler, records, key = DEVICE_KEY) {
  return handler(makeCtx({ deviceId: DEVICE_ID, key, records }));
}

function validRow(overrides = {}) {
  return {
    machineUserId: "ESSL-1001",
    studentName: "Ignored Name",
    date: "2026-12-01",
    inTime: "09:02",
    outTime: "16:45",
    rowId: "row-1",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

describe("validateSyncRecord", () => {
  it("accepts a valid row and normalizes times/status", () => {
    const result = validateSyncRecord(validRow());
    assert.equal(result.ok, true);
    assert.equal(result.value.machineUserId, "ESSL-1001");
    assert.equal(result.value.status, "PRESENT");
    assert.equal(result.value.inTime, "09:02:00");
    assert.equal(result.value.outTime, "16:45:00");
    assert.equal(result.value.subjectId, null);
  });

  it("accepts an explicit ABSENT row with no times", () => {
    const result = validateSyncRecord(
      validRow({ status: "absent", inTime: "", outTime: "" }),
    );
    assert.equal(result.ok, true);
    assert.equal(result.value.status, "ABSENT");
    assert.equal(result.value.inTime, null);
  });

  it("rejects invalid dates, times, ordering and missing ids", () => {
    assert.equal(validateSyncRecord(validRow({ date: "2026-02-30" })).ok, false);
    assert.equal(validateSyncRecord(validRow({ date: "01-12-2026" })).ok, false);
    assert.equal(validateSyncRecord(validRow({ inTime: "25:00" })).ok, false);
    assert.equal(validateSyncRecord(validRow({ inTime: "9am" })).ok, false);
    assert.equal(validateSyncRecord(validRow({ outTime: "08:00" })).ok, false);
    assert.equal(validateSyncRecord(validRow({ machineUserId: "" })).ok, false);
    assert.equal(validateSyncRecord(validRow({ inTime: "", status: "" })).ok, false);
    assert.equal(validateSyncRecord(validRow({ status: "MAYBE" })).ok, false);
    assert.equal(
      validateSyncRecord(validRow({ status: "ABSENT", inTime: "09:00" })).ok,
      false,
    );
    assert.equal(
      validateSyncRecord(validRow({ status: "ABSENT", inTime: "", outTime: "16:00" })).ok,
      false,
    );
    assert.equal(
      validateSyncRecord(validRow({ status: "PRESENT", inTime: "" })).ok,
      false,
    );
  });

  it("rejects unsafe subject ids", () => {
    assert.equal(validateSyncRecord(validRow({ subjectId: "A/B" })).ok, false);
    assert.equal(validateSyncRecord(validRow({ subjectId: "SUB-1" })).ok, true);
  });
});

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

describe("authenticateSyncDevice", () => {
  let db;
  beforeEach(() => {
    db = new FakeDb();
    seedBase(db);
  });

  it("accepts the registered device with the correct key", async () => {
    const device = await authenticateSyncDevice(
      makeCtx({ deviceId: DEVICE_ID, key: DEVICE_KEY, records: [] }),
      db,
      { HttpError },
    );
    assert.equal(device.deviceId, DEVICE_ID);
  });

  it("trims surrounding whitespace from presented credentials", async () => {
    const device = await authenticateSyncDevice(
      makeCtx({
        deviceId: `  ${DEVICE_ID}  `,
        key: `  ${DEVICE_KEY}  `,
        records: [],
      }),
      db,
      { HttpError },
    );
    assert.equal(device.deviceId, DEVICE_ID);
  });

  it("rejects missing, unknown, wrong-key, wrong-purpose and inactive devices", async () => {
    await assert.rejects(
      authenticateSyncDevice(makeCtx({ deviceId: "", key: "", records: [] }), db, {
        HttpError,
      }),
      (err) => err.code === "unauthenticated",
    );
    await assert.rejects(
      authenticateSyncDevice(
        makeCtx({ deviceId: "nope", key: DEVICE_KEY, records: [] }),
        db,
        { HttpError },
      ),
      (err) => err.code === "unauthenticated",
    );
    await assert.rejects(
      authenticateSyncDevice(
        makeCtx({ deviceId: DEVICE_ID, key: "wrong", records: [] }),
        db,
        { HttpError },
      ),
      (err) => err.code === "unauthenticated",
    );

    db.seed("device_registrations", "wrong-purpose", {
      isActive: true,
      purpose: "RFID_READER",
      deviceKeyHash: KEY_HASH,
    });
    await assert.rejects(
      authenticateSyncDevice(
        makeCtx({ deviceId: "wrong-purpose", key: DEVICE_KEY, records: [] }),
        db,
        { HttpError },
      ),
      (err) => err.code === "permission-denied",
    );

    db.seed("device_registrations", "inactive", {
      isActive: false,
      purpose: "EXCEL_SYNC",
      deviceKeyHash: KEY_HASH,
    });
    await assert.rejects(
      authenticateSyncDevice(
        makeCtx({ deviceId: "inactive", key: DEVICE_KEY, records: [] }),
        db,
        { HttpError },
      ),
      (err) => err.code === "permission-denied",
    );
  });
});

describe("sync-authenticated student listing + history (archive reads)", () => {
  let db;
  beforeEach(() => {
    db = new FakeDb();
    seedBase(db);
  });

  function historyCtx(studentUid, key = DEVICE_KEY) {
    return {
      req: {
        headers: { "x-sync-device-id": DEVICE_ID, "x-sync-key": key },
      },
      data: { studentUid },
      hasBearerToken: false,
    };
  }

  it("listStudentsUsingSync returns seeded students for the registered device", async () => {
    const result = await listStudentsUsingSync(
      makeCtx({ deviceId: DEVICE_ID, key: DEVICE_KEY, records: [] }),
      db,
      { HttpError },
    );
    const rolls = result.students.map((s) => s.rollNumber).sort();
    assert.deepEqual(rolls, ["ITI2024001", "ITI2024002", "ITI2099"]);
    assert.ok(result.students.every((s) => typeof s.uid === "string" && s.uid.length > 0));
  });

  it("listStudentsUsingSync rejects wrong-key and unknown devices", async () => {
    await assert.rejects(
      listStudentsUsingSync(
        makeCtx({ deviceId: DEVICE_ID, key: "wrong", records: [] }),
        db,
        { HttpError },
      ),
      (err) => err.code === "unauthenticated",
    );
    await assert.rejects(
      listStudentsUsingSync(
        makeCtx({ deviceId: "nope", key: DEVICE_KEY, records: [] }),
        db,
        { HttpError },
      ),
      (err) => err.code === "unauthenticated",
    );
  });

  it("getStudentAttendanceHistoryUsingSync returns deduped history for the device", async () => {
    db.seed("attendance_records", `${STUDENT_A}_2026-12-01`, {
      studentId: STUDENT_A,
      date: "2026-12-01",
      inTime: "2026-12-01T09:02:00.000Z",
      outTime: "2026-12-01T16:45:00.000Z",
      status: "PRESENT",
    });
    db.seed("attendance_records", `${STUDENT_A}_2026-12-02`, {
      studentUid: STUDENT_A,
      date: "2026-12-02",
      inTime: null,
      outTime: null,
      status: "ABSENT",
    });
    const result = await getStudentAttendanceHistoryUsingSync(
      historyCtx(STUDENT_A),
      db,
      { HttpError },
    );
    assert.equal(result.studentUid, STUDENT_A);
    assert.deepEqual(
      result.records.map((r) => r.date),
      ["2026-12-01", "2026-12-02"],
    );
    assert.equal(result.records[0].inTime, "2026-12-01T09:02:00.000Z");
    assert.equal(result.records[1].status, "ABSENT");
  });

  it("getStudentAttendanceHistoryUsingSync rejects bad devices and missing uid", async () => {
    await assert.rejects(
      getStudentAttendanceHistoryUsingSync(historyCtx(STUDENT_A, "wrong"), db, {
        HttpError,
      }),
      (err) => err.code === "unauthenticated",
    );
    await assert.rejects(
      getStudentAttendanceHistoryUsingSync(historyCtx(""), db, { HttpError }),
      (err) => err.code === "invalid-argument",
    );
  });
});

// ---------------------------------------------------------------------------
// Processing
// ---------------------------------------------------------------------------

describe("syncAttendance handler", () => {
  let db;
  let handler;
  let audits;

  beforeEach(() => {
    db = new FakeDb();
    seedBase(db);
    audits = [];
    handler = createSyncAttendanceHandler({
      db,
      audit: async (entry) => audits.push(entry),
      HttpError,
      now: () => new Date("2026-12-05T10:00:00.000Z"),
      newBatchId: () => "batch-test-1",
    });
  });

  it("maps by deviceUserId and writes the existing attendance schema", async () => {
    const result = await run(handler, [validRow()]);

    assert.equal(result.success, true);
    assert.equal(result.batchId, "batch-test-1");
    assert.equal(result.received, 1);
    assert.equal(result.synced, 1);
    assert.equal(result.results[0].status, "synced");

    const docId = attendanceDocId(STUDENT_A, "2026-12-01", null);
    assert.equal(result.results[0].attendanceRecordId, docId);

    const written = db.read("attendance_records", docId);
    assert.deepEqual(Object.keys(written).sort(), ["date", "inTime", "outTime", "status", "studentId"]);
    assert.equal(written.studentId, STUDENT_A);
    assert.equal(written.date, "2026-12-01");
    assert.equal(written.status, "PRESENT");
    assert.ok(written.inTime instanceof Date);
    assert.equal(localHMS(written.inTime), "09:02:00");
    assert.ok(written.outTime instanceof Date);
    assert.equal(localHMS(written.outTime), "16:45:00");
    assert.equal(audits.length, 1);
    assert.equal(audits[0].details.result, "EXCEL_SYNC");
  });

  it("falls back to the unique roll number and never matches by name", async () => {
    const byRoll = await run(handler, [
      validRow({
        machineUserId: "iti2024002",
        studentName: "Aarav Sharma",
        date: "2026-12-02",
      }),
    ]);
    assert.equal(byRoll.synced, 1);
    assert.equal(byRoll.results[0].studentUid, STUDENT_B);

    const byNameOnly = await run(handler, [
      validRow({
        machineUserId: "AaravSharma",
        studentName: "Aarav Sharma",
        date: "2026-12-03",
      }),
    ]);
    assert.equal(byNameOnly.unknownStudents, 1);
    assert.equal(
      db.read(
        "attendance_records",
        attendanceDocId("AaravSharma", "2026-12-03", null),
      ),
      undefined,
    );
  });

  it("reports unknown, ambiguous, inactive and invalid rows without stopping the batch", async () => {
    db.seed("Students", "dup1", {
      name: "Dup One",
      status: "ACTIVE",
      deviceUserId: "DUP-1",
      rollNumber: "D1",
    });
    db.seed("Students", "dup2", {
      name: "Dup Two",
      status: "ACTIVE",
      deviceUserId: "DUP-1",
      rollNumber: "D2",
    });

    const result = await run(handler, [
      validRow(),
      validRow({ machineUserId: "ESSL-9999", date: "2026-12-02" }),
      validRow({ machineUserId: "DUP-1", date: "2026-12-02" }),
      validRow({ machineUserId: "ESSL-2000", date: "2026-12-02" }),
      validRow({ date: "bad-date", rowId: "bad" }),
      validRow({ machineUserId: "ITI2024002", date: "2026-12-02", rowId: "good-2" }),
    ]);

    assert.equal(result.received, 6);
    assert.equal(result.synced, 2);
    assert.equal(result.unknownStudents, 1);
    assert.equal(result.ambiguousStudents, 1);
    assert.equal(result.inactiveStudents, 1);
    assert.equal(result.invalid, 1);

    const statuses = result.results.map((entry) => entry.status);
    assert.deepEqual(statuses, [
      "synced",
      "unknown_student",
      "ambiguous_student",
      "inactive_student",
      "invalid",
      "synced",
    ]);
  });

  it("de-duplicates within a batch and across repeated runs", async () => {
    const batch = await run(handler, [
      validRow(),
      validRow({ rowId: "row-1-copy" }),
    ]);
    assert.equal(batch.synced, 1);
    assert.equal(batch.duplicates, 1);

    const again = await run(handler, [validRow()]);
    assert.equal(again.synced, 0);
    assert.equal(again.duplicates, 1);
    assert.equal(again.results[0].status, "duplicate");

    const docId = attendanceDocId(STUDENT_A, "2026-12-01", null);
    assert.equal(db.read("attendance_records", docId).status, "PRESENT");
  });

  it("dedupes approved-schema records with Firestore Timestamp in/out times", async () => {
    const docId = attendanceDocId(STUDENT_A, "2026-12-01", null);
    const inDate = new Date(2026, 11, 1, 9, 2, 0);
    const outDate = new Date(2026, 11, 1, 16, 45, 0);
    // Admin SDK reads Firestore timestamps as objects exposing seconds and
    // toDate(); persistence stores inTime/outTime as timestamps (no punches).
    db.seed("attendance_records", docId, {
      studentId: STUDENT_A,
      date: "2026-12-01",
      status: "PRESENT",
      inTime: { seconds: Math.floor(inDate.getTime() / 1000), nanoseconds: 0 },
      outTime: { seconds: Math.floor(outDate.getTime() / 1000), nanoseconds: 0 },
    });

    const same = await run(handler, [validRow()]);
    assert.equal(same.duplicates, 1);
    assert.equal(same.updated, 0);
    assert.equal(same.results[0].status, "duplicate");
    assert.equal(audits.length, 0);

    const superset = await run(handler, [
      validRow({
        rowId: "row-2",
        inTime: "09:02",
        outTime: "17:30",
        punches: ["09:02", "16:45", "17:30"],
      }),
    ]);
    assert.equal(superset.updated, 1);
    assert.equal(superset.duplicates, 0);
    assert.equal(superset.results[0].status, "updated");
    assert.equal(localHMS(db.read("attendance_records", docId).outTime), "17:30:00");
  });

  it("preserves manually marked attendance and never overwrites it", async () => {
    const docId = attendanceDocId(STUDENT_A, "2026-12-01", null);
    db.seed("attendance_records", docId, {
      studentId: STUDENT_A,
      date: "2026-12-01",
      inTime: null,
      outTime: null,
      status: "LATE",
      source: "MANUAL",
      markedBy: "teacher-uid",
      notes: "Marked by teacher",
    });

    const result = await run(handler, [validRow()]);
    assert.equal(result.synced, 0);
    assert.equal(result.manualConflicts, 1);
    assert.equal(result.results[0].status, "manual_conflict");

    const preserved = db.read("attendance_records", docId);
    assert.equal(preserved.status, "LATE");
    assert.equal(preserved.markedBy, "teacher-uid");
    assert.equal(preserved.notes, "Marked by teacher");
    assert.equal(preserved.source, "MANUAL");
  });

  it("treats an existing machine record as a duplicate (not a conflict)", async () => {
    const docId = attendanceDocId(STUDENT_B, "2026-12-02", null);
    db.seed("attendance_records", docId, {
      studentUid: STUDENT_B,
      date: "2026-12-02",
      status: "PRESENT",
      source: "MACHINE",
    });

    const result = await run(handler, [
      validRow({ machineUserId: "ITI2024002", date: "2026-12-02" }),
    ]);
    assert.equal(result.duplicates, 1);
    assert.equal(result.manualConflicts, 0);
  });

  it("ignores subjects in the daily model and supports explicit statuses", async () => {
    const result = await run(handler, [
      validRow({ subjectId: "SUB-1", status: "HALF_DAY", outTime: "12:30" }),
    ]);
    assert.equal(result.synced, 1);
    const docId = attendanceDocId(STUDENT_A, "2026-12-01");
    const written = db.read("attendance_records", docId);
    assert.equal(written.subjectId, undefined);
    assert.equal(written.status, "HALF_DAY");
    assert.equal(localHM(written.outTime), "12:30");
  });

  it("writes only approved fields (no snapshots) onto the daily record", async () => {
    const result = await run(handler, [validRow()]);
    assert.equal(result.synced, 1);
    const written = db.read(
      "attendance_records",
      attendanceDocId(STUDENT_A, "2026-12-01"),
    );
    assert.deepEqual(Object.keys(written).sort(), ["date", "inTime", "outTime", "status", "studentId"]);
    assert.equal(localHMS(written.inTime), "09:02:00");
    assert.equal(localHMS(written.outTime), "16:45:00");
  });

  it("enforces one record per student per day inside a batch", async () => {
    const result = await run(handler, [
      validRow({ subjectId: "SUB-A" }),
      validRow({ subjectId: "SUB-B", rowId: "second-subject" }),
    ]);
    assert.equal(result.synced, 1);
    assert.equal(result.duplicates, 1);
    assert.equal(result.results[1].attendanceRecordId, attendanceDocId(STUDENT_A, "2026-12-01"));
  });

  it("updates a legacy GENERAL document in place instead of creating a second daily record", async () => {
    const legacyId = `${STUDENT_A}_2026-12-01_GENERAL`;
    db.seed("attendance_records", legacyId, {
      studentUid: STUDENT_A,
      date: "2026-12-01",
      subjectId: null,
      status: "PRESENT",
      source: "MACHINE",
      ingestion: "EXCEL_SYNC",
      checkInTime: "09:02:00",
      checkOutTime: "16:45:00",
      punches: ["09:02:00", "16:45:00"],
      punchCount: 2,
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
      updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    });

    const result = await run(handler, [
      {
        machineUserId: "ESSL-1001",
        date: "2026-12-01",
        punches: ["09:02", "12:30", "16:45"],
        rowId: "legacy-superset",
      },
    ]);
    assert.equal(result.updated, 1);
    assert.equal(result.results[0].attendanceRecordId, legacyId);
    const legacy = db.read("attendance_records", legacyId);
    assert.ok(legacy.inTime instanceof Date);
    assert.equal(localHM(legacy.inTime), "09:02");
    assert.equal(localHM(legacy.outTime), "16:45");
    assert.equal(
      db.read("attendance_records", attendanceDocId(STUDENT_A, "2026-12-01")),
      undefined,
    );
  });

  it("preserves a legacy manual document instead of creating a daily record", async () => {
    const legacyId = `${STUDENT_A}_2026-12-01_GENERAL`;
    db.seed("attendance_records", legacyId, {
      studentUid: STUDENT_A,
      date: "2026-12-01",
      status: "LATE",
      source: "MANUAL",
      markedBy: "teacher-uid",
      notes: "Manual",
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
    });

    const result = await run(handler, [validRow()]);
    assert.equal(result.manualConflicts, 1);
    assert.equal(result.results[0].attendanceRecordId, legacyId);
    const preserved = db.read("attendance_records", legacyId);
    assert.equal(preserved.status, "LATE");
    assert.equal(preserved.punches, undefined);
    assert.equal(
      db.read("attendance_records", attendanceDocId(STUDENT_A, "2026-12-01")),
      undefined,
    );
  });

  it("rejects missing, empty and oversized batches", async () => {
    await assert.rejects(handler(makeCtx({ deviceId: DEVICE_ID, key: DEVICE_KEY, records: [] })), {
      code: "invalid-argument",
    });
    const tooMany = Array.from({ length: MAX_RECORDS_PER_BATCH + 1 }, () => validRow());
    await assert.rejects(run(handler, tooMany), { code: "invalid-argument" });
  });

  it("rejects unauthenticated callers before touching attendance", async () => {
    await assert.rejects(
      handler(makeCtx({ deviceId: DEVICE_ID, key: "wrong", records: [validRow()] })),
      (err) => err.code === "unauthenticated",
    );
    assert.equal(db.read("attendance_records", attendanceDocId(STUDENT_A, "2026-12-01", null)), undefined);
  });
});

// ---------------------------------------------------------------------------
// Phase 2: multi-punch processing
// ---------------------------------------------------------------------------

describe("validateSyncRecord (multi-punch)", () => {
  it("sorts, de-duplicates and derives check-in/check-out from punches", () => {
    const result = validateSyncRecord({
      machineUserId: "ESSL-1001",
      date: "2026-12-01",
      punches: ["16:45", "09:02", "09:02", "12:30"],
      rowId: "multi-1",
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.value.punches, ["09:02:00", "12:30:00", "16:45:00"]);
    assert.equal(result.value.punchCount, 3);
    assert.equal(result.value.inTime, "09:02:00");
    assert.equal(result.value.outTime, "16:45:00");
    assert.equal(result.value.status, "PRESENT");
  });

  it("keeps a single punch as check-in without inventing a check-out", () => {
    const result = validateSyncRecord({
      machineUserId: "ESSL-1001",
      date: "2026-12-01",
      punches: ["09:02"],
    });
    assert.equal(result.ok, true);
    assert.equal(result.value.inTime, "09:02:00");
    assert.equal(result.value.outTime, null);
    assert.equal(result.value.punchCount, 1);
  });

  it("accepts an empty punch list only for ABSENT", () => {
    const absent = validateSyncRecord({
      machineUserId: "ESSL-1001",
      date: "2026-12-01",
      status: "ABSENT",
      punches: [],
    });
    assert.equal(absent.ok, true);
    assert.deepEqual(absent.value.punches, []);
    assert.equal(absent.value.punchCount, 0);

    const present = validateSyncRecord({
      machineUserId: "ESSL-1001",
      date: "2026-12-01",
      punches: [],
    });
    assert.equal(present.ok, false);
  });

  it("rejects inconsistent, malformed and oversized punch lists", () => {
    const base = { machineUserId: "ESSL-1001", date: "2026-12-01" };
    assert.equal(
      validateSyncRecord({ ...base, punches: ["09:02", "16:45"], inTime: "09:00" }).ok,
      false,
    );
    assert.equal(
      validateSyncRecord({ ...base, punches: ["09:02", "16:45"], outTime: "16:00" }).ok,
      false,
    );
    assert.equal(
      validateSyncRecord({ ...base, punches: ["09:02"], outTime: "16:00" }).ok,
      false,
    );
    assert.equal(
      validateSyncRecord({ ...base, status: "ABSENT", punches: ["09:02"] }).ok,
      false,
    );
    assert.equal(
      validateSyncRecord({ ...base, punches: ["9am"] }).ok,
      false,
    );
    assert.equal(validateSyncRecord({ ...base, punches: "09:02" }).ok, false);
    assert.equal(
      validateSyncRecord({ ...base, punches: [9.02] }).ok,
      false,
    );
    assert.equal(
      validateSyncRecord({
        ...base,
        punches: Array.from({ length: 65 }, (_, i) => `0${Math.floor(i / 60)}:00`),
      }).ok,
      false,
    );
  });
});

describe("syncAttendance handler (multi-punch)", () => {
  let db;
  let handler;
  let audits;

  beforeEach(() => {
    db = new FakeDb();
    seedBase(db);
    audits = [];
    handler = createSyncAttendanceHandler({
      db,
      audit: async (entry) => audits.push(entry),
      HttpError,
      now: () => new Date("2026-12-05T10:00:00.000Z"),
      newBatchId: () => "batch-multi-1",
    });
  });

  it("writes the punch history while keeping check-in/check-out as its ends", async () => {
    const result = await run(handler, [
      {
        machineUserId: "ESSL-1001",
        date: "2026-12-01",
        inTime: "09:02",
        outTime: "16:45",
        punches: ["16:45", "09:02", "12:30", "12:30"],
        rowId: "multi-1",
      },
    ]);

    assert.equal(result.synced, 1);
    const docId = attendanceDocId(STUDENT_A, "2026-12-01", null);
    const written = db.read("attendance_records", docId);
    assert.equal(written.punches, undefined);
    assert.equal(written.punchCount, undefined);
    assert.equal(localHMS(written.inTime), "09:02:00");
    assert.equal(localHMS(written.outTime), "16:45:00");
  });

  it("stores a single punch with no check-out time", async () => {
    const result = await run(handler, [
      {
        machineUserId: "ESSL-1001",
        date: "2026-12-01",
        punches: ["09:02"],
        rowId: "single-1",
      },
    ]);
    assert.equal(result.synced, 1);
    const written = db.read(
      "attendance_records",
      attendanceDocId(STUDENT_A, "2026-12-01", null),
    );
    assert.equal(localHMS(written.inTime), "09:02:00");
    assert.equal(written.outTime, null);
    assert.equal(written.punchCount, undefined);
  });

  it("updates an Excel-synced record when a later upload adds punches", async () => {
    const docId = attendanceDocId(STUDENT_A, "2026-12-01", null);
    const createdAt = new Date("2026-12-01T00:00:00.000Z");
    db.seed("attendance_records", docId, {
      studentUid: STUDENT_A,
      date: "2026-12-01",
      subjectId: null,
      status: "PRESENT",
      source: "MACHINE",
      ingestion: "EXCEL_SYNC",
      deviceId: DEVICE_ID,
      markedBy: `device:${DEVICE_ID}`,
      checkInTime: "09:02:00",
      checkOutTime: "16:45:00",
      punches: ["09:02:00", "16:45:00"],
      punchCount: 2,
      createdAt,
      updatedAt: createdAt,
    });

    const result = await run(handler, [
      {
        machineUserId: "ESSL-1001",
        date: "2026-12-01",
        punches: ["09:02", "12:30", "16:45", "17:10"],
        rowId: "multi-update-1",
      },
    ]);

    assert.equal(result.updated, 1);
    assert.equal(result.synced, 0);
    assert.equal(result.duplicates, 0);
    assert.equal(result.results[0].status, "updated");

    const written = db.read("attendance_records", docId);
    assert.equal(localHMS(written.inTime), "09:02:00");
    assert.equal(localHMS(written.outTime), "17:10:00");
    assert.equal(written.createdAt.getTime(), createdAt.getTime());
    assert.equal(audits.length, 1);
    assert.equal(audits[0].details.result, "EXCEL_SYNC_UPDATE");
    assert.equal(audits[0].details.punchCount, 4);
  });

  it("treats the same or a smaller punch set as a duplicate and never downgrades", async () => {
    const docId = attendanceDocId(STUDENT_A, "2026-12-01", null);
    db.seed("attendance_records", docId, {
      studentUid: STUDENT_A,
      date: "2026-12-01",
      subjectId: null,
      status: "PRESENT",
      source: "MACHINE",
      ingestion: "EXCEL_SYNC",
      deviceId: DEVICE_ID,
      checkInTime: "09:02:00",
      checkOutTime: "16:45:00",
      punches: ["09:02:00", "12:30:00", "16:45:00"],
      punchCount: 3,
      updatedAt: new Date("2026-12-02T00:00:00.000Z"),
    });

    const same = await run(handler, [
      {
        machineUserId: "ESSL-1001",
        date: "2026-12-01",
        punches: ["09:02", "12:30", "16:45"],
        rowId: "same-1",
      },
    ]);
    assert.equal(same.duplicates, 1);
    assert.equal(same.updated, 0);

    const smaller = await run(handler, [
      {
        machineUserId: "ESSL-1001",
        date: "2026-12-01",
        punches: ["09:02", "16:45"],
        rowId: "smaller-1",
      },
    ]);
    assert.equal(smaller.duplicates, 1);
    assert.equal(smaller.updated, 0);

    const written = db.read("attendance_records", docId);
    assert.equal(written.punchCount, 3);
    assert.equal(written.checkOutTime, "16:45:00");
    assert.equal(
      written.updatedAt.toISOString(),
      "2026-12-02T00:00:00.000Z",
    );
  });

  it("never updates manually marked attendance, even with new punches", async () => {
    const docId = attendanceDocId(STUDENT_A, "2026-12-01", null);
    db.seed("attendance_records", docId, {
      studentUid: STUDENT_A,
      date: "2026-12-01",
      status: "LATE",
      source: "MANUAL",
      markedBy: "teacher-uid",
      notes: "Manual",
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
    });

    const result = await run(handler, [
      {
        machineUserId: "ESSL-1001",
        date: "2026-12-01",
        punches: ["09:02", "12:30", "16:45"],
        rowId: "manual-1",
      },
    ]);
    assert.equal(result.manualConflicts, 1);
    assert.equal(result.updated, 0);

    const written = db.read("attendance_records", docId);
    assert.equal(written.status, "LATE");
    assert.equal(written.markedBy, "teacher-uid");
    assert.equal(written.punches, undefined);
  });

  it("does not update RFID or other machine records", async () => {
    const docId = attendanceDocId(STUDENT_A, "2026-12-01", null);
    db.seed("attendance_records", docId, {
      studentUid: STUDENT_A,
      date: "2026-12-01",
      status: "PRESENT",
      source: "RFID",
      checkInTime: "09:00:00",
      checkOutTime: "16:00:00",
      updatedAt: new Date("2026-12-02T00:00:00.000Z"),
    });

    const result = await run(handler, [
      {
        machineUserId: "ESSL-1001",
        date: "2026-12-01",
        punches: ["09:02", "12:30", "16:45"],
        rowId: "rfid-1",
      },
    ]);
    assert.equal(result.duplicates, 1);
    assert.equal(result.updated, 0);
    assert.equal(result.manualConflicts, 0);

    const written = db.read("attendance_records", docId);
    assert.equal(written.source, "RFID");
    assert.equal(written.checkOutTime, "16:00:00");
    assert.equal(written.punches, undefined);
  });

  it("de-duplicates two records for the same document inside one batch", async () => {
    const result = await run(handler, [
      {
        machineUserId: "ESSL-1001",
        date: "2026-12-01",
        punches: ["09:02", "12:30"],
        rowId: "batch-a",
      },
      {
        machineUserId: "ESSL-1001",
        date: "2026-12-01",
        punches: ["09:02", "12:30", "16:45"],
        rowId: "batch-b",
      },
    ]);
    assert.equal(result.synced, 1);
    assert.equal(result.duplicates, 1);
    assert.equal(result.updated, 0);
  });
});

// ---------------------------------------------------------------------------
// Direct processor (dependency-injection contract)
// ---------------------------------------------------------------------------

describe("processSyncBatch", () => {
  it("requires an authenticated device", async () => {
    const db = new FakeDb();
    await assert.rejects(
      processSyncBatch({ db, device: null, records: [validRow()] }),
      /authenticated device/,
    );
  });
});

// ---------------------------------------------------------------------------
// Phase 3: punch direction preservation
// ---------------------------------------------------------------------------

describe("Phase 3 punch directions", () => {
  let db;
  let handler;

  beforeEach(() => {
    db = new FakeDb();
    seedBase(db);
    handler = createSyncAttendanceHandler({
      db,
      audit: async () => {},
      HttpError,
      now: () => new Date("2026-12-05T10:00:00.000Z"),
      newBatchId: () => "batch-phase3-1",
    });
  });

  it("validates and normalizes explicit IN/OUT directions", () => {
    const result = validateSyncRecord(
      validRow({
        punches: ["09:02", "12:30", "16:45"],
        punchDirections: { "09:02": "in", "16:45:00": "OUT" },
      }),
    );
    assert.equal(result.ok, true);
    assert.deepEqual(result.value.punchDirections, {
      "09:02:00": "IN",
      "16:45:00": "OUT",
    });
    // Partial direction metadata is allowed; it is never invented for the
    // punch that has no direction.
    assert.equal(result.value.punchDirections["12:30:00"], undefined);
  });

  it("rejects unknown, mismatched, conflicting and ABSENT directions", () => {
    const punches = ["09:02", "16:45"];
    assert.equal(
      validateSyncRecord(
        validRow({ punches, punchDirections: { "10:00:00": "IN" } }),
      ).ok,
      false,
    );
    assert.equal(
      validateSyncRecord(
        validRow({ punches, punchDirections: { "09:02:00": "SIDEWAYS" } }),
      ).ok,
      false,
    );
    assert.equal(
      validateSyncRecord(
        validRow({
          punches,
          punchDirections: { "09:02": "IN", "09:02:00": "OUT" },
        }),
      ).ok,
      false,
    );
    assert.equal(
      validateSyncRecord(
        validRow({
          status: "ABSENT",
          inTime: "",
          outTime: "",
          punches: [],
          punchDirections: { "09:02:00": "IN" },
        }),
      ).ok,
      false,
    );
    assert.equal(
      validateSyncRecord(validRow({ punches, punchDirections: ["IN"] })).ok,
      false,
    );
  });

  it("does not persist punch directions (approved schema) but keeps time ends on superset update", async () => {
    const created = await run(handler, [
      {
        machineUserId: "ESSL-1001",
        date: "2026-12-01",
        punches: ["09:02", "16:45"],
        punchDirections: { "09:02:00": "IN", "16:45:00": "OUT" },
        rowId: "dir-create",
      },
    ]);
    assert.equal(created.synced, 1);
    const docId = attendanceDocId(STUDENT_A, "2026-12-01", null);
    assert.equal(db.read("attendance_records", docId).punchDirections, undefined);
    assert.equal(localHMS(db.read("attendance_records", docId).inTime), "09:02:00");
    assert.equal(localHMS(db.read("attendance_records", docId).outTime), "16:45:00");

    const updated = await run(handler, [
      {
        machineUserId: "ESSL-1001",
        date: "2026-12-01",
        punches: ["09:02", "12:30", "16:45"],
        punchDirections: {
          "09:02:00": "IN",
          "12:30:00": "OUT",
          "16:45:00": "IN",
        },
        rowId: "dir-update",
      },
    ]);
    assert.equal(updated.updated, 1);
    assert.equal(db.read("attendance_records", docId).punchDirections, undefined);
    assert.equal(localHMS(db.read("attendance_records", docId).outTime), "16:45:00");
  });

  it("treats a direction-only upload for identical punches as duplicate", async () => {
    const docId = attendanceDocId(STUDENT_A, "2026-12-01", null);
    db.seed("attendance_records", docId, {
      studentUid: STUDENT_A,
      date: "2026-12-01",
      subjectId: null,
      status: "PRESENT",
      source: "MACHINE",
      ingestion: "EXCEL_SYNC",
      deviceId: DEVICE_ID,
      checkInTime: "09:02:00",
      checkOutTime: "16:45:00",
      punches: ["09:02:00", "16:45:00"],
      punchCount: 2,
      updatedAt: new Date("2026-12-02T00:00:00.000Z"),
    });

    const record = {
      machineUserId: "ESSL-1001",
      date: "2026-12-01",
      punches: ["09:02", "16:45"],
      punchDirections: { "09:02:00": "IN", "16:45:00": "OUT" },
      rowId: "dir-only",
    };
    const first = await run(handler, [record]);
    assert.equal(first.duplicates, 1);
    assert.equal(first.updated, 0);
    const written = db.read("attendance_records", docId);
    assert.equal(written.punchDirections, undefined);

    const replay = await run(handler, [record]);
    assert.equal(replay.duplicates, 1);
    assert.equal(replay.updated, 0);
  });

  it("never applies punch directions to manual attendance", async () => {
    const docId = attendanceDocId(STUDENT_A, "2026-12-01", null);
    db.seed("attendance_records", docId, {
      studentUid: STUDENT_A,
      date: "2026-12-01",
      status: "LATE",
      source: "MANUAL",
      markedBy: "teacher-uid",
      notes: "Manual",
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
    });

    const result = await run(handler, [
      {
        machineUserId: "ESSL-1001",
        date: "2026-12-01",
        punches: ["09:02", "12:30", "16:45"],
        punchDirections: { "09:02:00": "IN", "16:45:00": "OUT" },
        rowId: "dir-manual",
      },
    ]);
    assert.equal(result.manualConflicts, 1);
    assert.equal(result.updated, 0);
    const written = db.read("attendance_records", docId);
    assert.equal(written.status, "LATE");
    assert.equal(written.punchDirections, undefined);
    assert.equal(written.punches, undefined);
  });
});

// ---------------------------------------------------------------------------
// Phase 3: mapping resolution and read-only preview
// ---------------------------------------------------------------------------

describe("Phase 3 student mapping preview", () => {
  let db;
  beforeEach(() => {
    db = new FakeDb();
    seedBase(db);
  });

  it("detects cross-field and duplicate-roll ambiguity", async () => {
    // STUDENT_B has rollNumber ITI2024002 (deviceUserId null). This other
    // student claims that same value as a deviceUserId, so the uppercased
    // machine id resolves to two different students.
    db.seed("Students", "studentEdge", {
      uid: "studentEdge",
      name: "Edge",
      rollNumber: "EDGE-1",
      deviceUserId: "ITI2024002",
      status: "ACTIVE",
    });
    const crossField = await resolveStudent(db, "ITI2024002");
    assert.equal(crossField.status, "ambiguous_student");
    assert.equal(crossField.field, "deviceUserId/rollNumber");

    db.seed("Students", "dupRoll1", {
      name: "Dup Roll One",
      rollNumber: "DUPROLL1",
      deviceUserId: null,
      status: "ACTIVE",
    });
    db.seed("Students", "dupRoll2", {
      name: "Dup Roll Two",
      rollNumber: "DUPROLL1",
      deviceUserId: null,
      status: "ACTIVE",
    });
    const dupRoll = await resolveStudent(db, "duproll1");
    assert.equal(dupRoll.status, "ambiguous_student");
    assert.equal(dupRoll.field, "rollNumber");
  });

  it("previews matched/unmatched/ambiguous/inactive/invalid read-only", async () => {
    db.seed("Students", "studentEdge", {
      uid: "studentEdge",
      name: "Edge",
      rollNumber: "EDGE-1",
      deviceUserId: "ITI2024002",
      status: "ACTIVE",
    });
    const beforeA = db.read("Students", STUDENT_A);

    const preview = await previewStudentMapping({
      db,
      machineUserIds: [
        "ESSL-1001", // deviceUserId -> STUDENT_A
        "iti2024002", // lowercase device miss, roll -> STUDENT_B
        "ESSL-9999", // unknown
        "ESSL-2000", // inactive student
        "ITI2024002", // cross-field ambiguous
        "BAD ID!", // invalid characters (space and '!')
        "ESSL-1001", // duplicate input, ignored
      ],
    });

    assert.equal(preview.success, true);
    assert.equal(preview.total, 6);
    assert.equal(preview.ignoredDuplicates, 1);
    assert.deepEqual(preview.summary, {
      matched: 2,
      unmatched: 1,
      ambiguous: 1,
      inactive: 1,
      invalid: 1,
    });
    const byId = Object.fromEntries(
      preview.results.map((entry) => [entry.machineUserId, entry]),
    );
    assert.equal(byId["ESSL-1001"].status, "matched");
    assert.equal(byId["ESSL-1001"].field, "deviceUserId");
    assert.equal(byId["ESSL-1001"].studentUid, STUDENT_A);
    assert.equal(byId["iti2024002"].status, "matched");
    assert.equal(byId["iti2024002"].field, "rollNumber");
    assert.equal(byId["ESSL-9999"].status, "unknown_student");
    assert.equal(byId["ESSL-2000"].status, "inactive");
    assert.equal(byId["ITI2024002"].status, "ambiguous_student");
    assert.equal(byId["BAD ID!"].status, "invalid");

    // Read-only: nothing was written and student records are untouched.
    assert.deepEqual(db.read("Students", STUDENT_A), beforeA);
    assert.equal(
      db.read(
        "attendance_records",
        attendanceDocId(STUDENT_A, "2026-12-01", null),
      ),
      undefined,
    );
  });

  it("preview rejects bad input and requires device authentication", async () => {
    await assert.rejects(
      previewStudentMapping({ db, machineUserIds: [] }),
      (err) => err.code === "invalid-argument",
    );
    await assert.rejects(
      previewStudentMapping({ db, machineUserIds: ["ok", 42] }),
      (err) => err.code === "invalid-argument",
    );
    await assert.rejects(
      previewStudentMapping({
        db,
        machineUserIds: Array.from({ length: 1001 }, (_, i) => `ID-${i}`),
      }),
      (err) => err.code === "invalid-argument",
    );

    const previewHandler = createPreviewSyncMappingHandler({ db, HttpError });
    const ctx = (key) => ({
      req: {
        headers: { "x-sync-device-id": DEVICE_ID, "x-sync-key": key },
      },
      data: { machineUserIds: ["ESSL-1001"] },
      hasBearerToken: false,
    });
    await assert.rejects(
      previewHandler(ctx("wrong-key")),
      (err) => err.code === "unauthenticated",
    );
    const ok = await previewHandler(ctx(DEVICE_KEY));
    assert.equal(ok.success, true);
    assert.equal(ok.summary.matched, 1);
  });
});

// ---------------------------------------------------------------------------
// Student Master sync (dedicated purpose, preview + live)
// ---------------------------------------------------------------------------

describe("Student Master sync", () => {
  const MASTER_DEVICE = "master-pc-1";
  const MASTER_KEY = "master-test-key-not-a-real-secret";
  let db;
  let audits;
  let provisionCalls;
  let authUpdates;
  let syncMaster;
  let previewMaster;

  // Phase 2: sync-created students require a valid phone. Rows for NEW
  // rolls (rollNumber overridden) get a deterministic unique phone derived
  // from the roll; rows targeting the seeded existing student keep no
  // phone so update/unchanged behaviour is exercised as before.
  const masterRow = (overrides = {}) => {
    const row = {
      name: "Aarav Sharma",
      rollNumber: "ITI2024001",
      tradeId: "RACS",
      batchId: "BATCH-1",
      ...overrides,
    };
    if (overrides.rollNumber && !("phone" in overrides)) {
      const digits = String(overrides.rollNumber).replace(/\D/g, "") || "1001";
      row.phone = digits.padStart(10, "0").slice(-10);
    }
    // Phase 7 Correction: new sync-created students require a manually
    // supplied email in the row (never generated).
    if (overrides.rollNumber && !("email" in overrides)) {
      const digits = String(overrides.rollNumber).replace(/\D/g, "") || "1001";
      row.email = `sync.student${digits}@test.local`;
    }
    return row;
  };

  const deviceCtx = (rows, { deviceId = MASTER_DEVICE, key = MASTER_KEY } = {}) => ({
    req: { headers: { "x-sync-device-id": deviceId, "x-sync-key": key } },
    data: { rows },
    hasBearerToken: false,
  });

  const principalCtx = (rows) => ({
    req: { headers: {} },
    data: { rows },
    hasBearerToken: true,
    requirePrincipal: async () => ({ uid: "principal-1", role: "PRINCIPAL" }),
  });

  beforeEach(() => {
    db = new FakeDb();
    seedBase(db);
    audits = [];
    provisionCalls = [];
    authUpdates = [];
    db.seed("device_registrations", MASTER_DEVICE, {
      name: "Master sync PC",
      isActive: true,
      purpose: "STUDENT_MASTER_SYNC",
      deviceKeyHash: sha256Hex(MASTER_KEY),
    });
    db.seed("Trades", "RACS", { code: "RACS", name: "Refrigeration" });
    db.seed("Trades", "FITS", { code: "FITS", name: "Fitter" });
    db.seed("batches", "BATCH-1", { tradeId: "RACS", name: "Batch 1" });
    db.seed("batches", "BATCH-2", { tradeId: "FITS", name: "Batch 2" });
    db.seed("users", STUDENT_A, {
      uid: STUDENT_A,
      name: "Aarav Sharma",
      role: "STUDENT",
      status: "ACTIVE",
    });

    const fakeAuth = {
      getUserByEmail: async () => {
        const err = new Error("not found");
        err.code = "auth/user-not-found";
        throw err;
      },
      updateUser: async (uid, props) => {
        authUpdates.push({ uid, ...props });
      },
    };
    const fakeProvision = async (caller, row) => {
      provisionCalls.push({ caller, row });
      const uid = `new-${row.rollNumber}`;
      db.seed("Students", uid, { uid, ...row, status: row.status || "ACTIVE" });
      db.seed("users", uid, { uid, name: row.name, role: "STUDENT", status: row.status || "ACTIVE" });
      return { uid, rollNumber: row.rollNumber, email: row.email || "" };
    };

    syncMaster = createStudentMasterSyncHandler({
      db,
      auth: fakeAuth,
      audit: async (entry) => audits.push(entry),
      HttpError,
      provisionStudent: fakeProvision,
      now: () => new Date("2026-12-15T10:00:00.000Z"),
    });
    previewMaster = createPreviewStudentMasterSyncHandler({
      db,
      auth: fakeAuth,
      HttpError,
    });
  });

  it("rejects attendance-purpose devices and accepts the dedicated purpose", async () => {
    await assert.rejects(
      syncMaster(deviceCtx([masterRow()], { deviceId: DEVICE_ID, key: DEVICE_KEY })),
      (err) => err.code === "permission-denied",
    );
    const ok = await previewMaster(deviceCtx([masterRow()]));
    assert.equal(ok.success, true);
    assert.equal(ok.preview, true);
  });

  it("preview plans without writing", async () => {
    const before = db.collections.get("Students").docs.size;
    const result = await previewMaster(
      deviceCtx([
        masterRow(),
        masterRow({ name: "New Student", rollNumber: "3001" }),
      ]),
    );
    assert.equal(result.unchanged, 1);
    assert.equal(result.created, 1);
    assert.equal(provisionCalls.length, 0);
    assert.equal(db.collections.get("Students").docs.size, before);
  });

  it("creates once, then reports unchanged on rerun (no duplicate students)", async () => {
    const row = masterRow({ name: "New Student", rollNumber: "3001", deviceUserId: "ESSL-3001" });
    const first = await syncMaster(deviceCtx([row]));
    assert.equal(first.created, 1);
    assert.equal(provisionCalls.length, 1);
    assert.equal(provisionCalls[0].row.rollNumber, "3001");
    assert.equal(db.read("Students", "new-3001").deviceUserId, "ESSL-3001");

    const second = await syncMaster(deviceCtx([row]));
    assert.equal(second.unchanged, 1);
    assert.equal(second.created, 0);
    assert.equal(provisionCalls.length, 1);
  });

  it("updates name/trade/status with users sync, auth disable and audit", async () => {
    const result = await syncMaster(
      deviceCtx([
        masterRow({ name: "Aarav S. Sharma", tradeId: "FITS", batchId: "BATCH-2", status: "INACTIVE" }),
      ]),
    );
    assert.equal(result.updated, 1);
    assert.deepEqual(result.results[0].changedFields.sort(), ["name", "status", "tradeId"]);

    const student = db.read("Students", STUDENT_A);
    assert.equal(student.name, "Aarav S. Sharma");
    assert.equal(student.tradeId, "FITS");
    // Legacy batchId is neither read nor written by master sync anymore;
    // a pre-existing stored value is left untouched until data cleanup.
    assert.equal(student.batchId, "BATCH-1");
    assert.equal(student.status, "INACTIVE");

    assert.equal(student.isActive, false);
    assert.deepEqual(authUpdates, [{ uid: STUDENT_A, disabled: true }]);

    const syncAudit = audits.find((e) => e.action === "STUDENT_MASTER_SYNCED");
    assert.ok(syncAudit);
    assert.deepEqual(syncAudit.details.changedFields.sort(), ["name", "status", "tradeId"]);
  });

  it("classifies duplicate, invalid and ambiguous rows independently", async () => {
    const result = await previewMaster(
      deviceCtx([
        masterRow({ rollNumber: "3002" }),
        masterRow({ rollNumber: "3002" }),
        masterRow({ rollNumber: "3003", password: "should-not-be-accepted" }),
        masterRow({ rollNumber: "3004", deviceUserId: "ESSL-1001" }),
        masterRow({ rollNumber: "3005", tradeId: "NOPE" }),
      ]),
    );
    assert.deepEqual(
      result.results.map((r) => r.status),
      ["created", "duplicate", "invalid", "ambiguous", "invalid"],
    );
    // Preview only: nothing provisioned.
    assert.equal(provisionCalls.length, 0);
  });

  it("rejects new creations with non-numeric roll numbers but allows legacy updates", async () => {
    const created = await previewMaster(deviceCtx([masterRow({ rollNumber: "ABC123" })]));
    assert.equal(created.results[0].status, "invalid");
    assert.match(created.results[0].reason, /digits only/);
    // Existing legacy student ITI2024001 (masterRow default) still updates.
    const updated = await previewMaster(deviceCtx([masterRow({ name: "Aarav S. Sharma" })]));
    assert.equal(updated.results[0].status, "updated");
  });

  it("rejects structural errors before processing rows", async () => {
    await assert.rejects(syncMaster(deviceCtx([])), (err) => err.code === "invalid-argument");
    await assert.rejects(syncMaster(deviceCtx(undefined)), (err) => err.code === "invalid-argument");
    const tooMany = Array.from({ length: 201 }, (_, i) =>
      masterRow({ rollNumber: `4${String(i).padStart(3, "0")}` }),
    );
    await assert.rejects(syncMaster(deviceCtx(tooMany)), (err) => err.code === "invalid-argument");
    assert.equal(provisionCalls.length, 0);
  });

  it("accepts a PRINCIPAL bearer caller and leaves missing-from-file students untouched", async () => {
    const result = await syncMaster(
      principalCtx([masterRow({ rollNumber: "3009", name: "Principal Added" })]),
    );
    assert.equal(result.created, 1);
    assert.equal(provisionCalls[0].caller.uid, "principal-1");

    const untouched = db.read("Students", STUDENT_B);
    assert.equal(untouched.status, "ACTIVE");
    assert.equal(untouched.name, "Diya Patel");
  });

  it("requires a valid phone for new sync creations (Phase 2)", async () => {
    const missing = await previewMaster(
      deviceCtx([masterRow({ rollNumber: "3010", phone: "" })]),
    );
    assert.equal(missing.results[0].status, "invalid");
    assert.match(missing.results[0].reason, /Phone number is required/);

    const malformed = await previewMaster(
      deviceCtx([masterRow({ rollNumber: "3011", phone: "12345" })]),
    );
    assert.equal(malformed.results[0].status, "invalid");
    assert.match(malformed.results[0].reason, /Incorrect mobile number\. Enter a valid 10-digit mobile number\./);
    assert.equal(provisionCalls.length, 0);
  });

  it("requires a manually entered email for new sync creations (Phase 7 Correction)", async () => {
    const missing = await previewMaster(
      deviceCtx([masterRow({ rollNumber: "3012", email: "" })]),
    );
    assert.equal(missing.results[0].status, "invalid");
    assert.match(missing.results[0].reason, /Email is required/);
    assert.equal(provisionCalls.length, 0);
  });

  it("strict 10-digit phone rule: formatted numbers rejected, plain 10-digit updates stored as-is", async () => {
    const rejected = await syncMaster(
      deviceCtx([masterRow({ name: "Aarav Sharma", phone: "+91 98111-22222" })]),
    );
    assert.equal(rejected.results[0].status, "invalid");
    assert.match(rejected.results[0].reason, /Incorrect mobile number/);
    assert.notEqual(db.read("Students", STUDENT_A).phone, "+91 98111-22222");

    const result = await syncMaster(
      deviceCtx([masterRow({ name: "Aarav Sharma", phone: "9811122222" })]),
    );
    assert.equal(result.results[0].status, "updated");
    const student = db.read("Students", STUDENT_A);
    assert.equal(student.phone, "9811122222");
    assert.equal(student.phoneNormalized, "9811122222");
  });
});

// ---------------------------------------------------------------------------
// Lean daily attendance structure: students/{id}/attendance/{date} with
// only inTime/outTime (12-hour display form, missing out-time stays null).
// ---------------------------------------------------------------------------

describe("daily attendance structure (approved attendance_records)", () => {
  let db;
  let handler;

  beforeEach(() => {
    db = new FakeDb();
    seedBase(db);
    handler = createSyncAttendanceHandler({
      db,
      audit: async () => {},
      HttpError,
      now: () => new Date("2026-12-05T10:00:00.000Z"),
      newBatchId: () => "batch-lean-1",
    });
  });

  function readDaily(studentId, date) {
    return db.read("attendance_records", `${studentId}_${date}`);
  }
  const hhmm = (d) => (d instanceof Date ? localHM(d) : d);

  it("writes only approved fields to attendance_records on sync", async () => {
    const result = await run(handler, [validRow({ inTime: "09:05", outTime: "17:10" })]);
    assert.equal(result.results[0].status, "synced");
    const doc = readDaily(STUDENT_A, "2026-12-01");
    assert.deepEqual(Object.keys(doc).sort(), ["date", "inTime", "outTime", "status", "studentId"]);
    assert.equal(doc.studentId, STUDENT_A);
    assert.equal(doc.date, "2026-12-01");
    assert.equal(hhmm(doc.inTime), "09:05");
    assert.equal(hhmm(doc.outTime), "17:10");
    assert.equal(doc.status, "PRESENT");
  });

  it("re-uploading the same rows does not duplicate or change the record", async () => {
    await run(handler, [validRow()]);
    const first = readDaily(STUDENT_A, "2026-12-01");
    const second = await run(handler, [validRow()]);
    assert.equal(second.results[0].status, "duplicate");
    assert.deepEqual(readDaily(STUDENT_A, "2026-12-01"), first);
  });

  it("keeps a missing out-time null", async () => {
    await run(handler, [validRow({ inTime: "09:00", outTime: "" })]);
    const doc = readDaily(STUDENT_A, "2026-12-01");
    assert.equal(hhmm(doc.inTime), "09:00");
    assert.equal(doc.outTime, null);
  });

  it("updates the record when a later upload adds punches (correction)", async () => {
    await run(handler, [validRow({ inTime: "09:00", outTime: "" })]);
    const result = await run(handler, [
      validRow({ inTime: "09:00", outTime: "17:00", rowId: "row-2" }),
    ]);
    assert.equal(result.results[0].status, "updated");
    const doc = readDaily(STUDENT_A, "2026-12-01");
    assert.equal(hhmm(doc.inTime), "09:00");
    assert.equal(hhmm(doc.outTime), "17:00");
  });

  it("never overwrites a manual record", async () => {
    db.seed("attendance_records", `${STUDENT_A}_2026-12-01`, {
      studentId: STUDENT_A,
      date: "2026-12-01",
      inTime: null,
      outTime: null,
      status: "LATE",
      source: "MANUAL",
      markedBy: "teacher-1",
    });
    const result = await run(handler, [validRow()]);
    assert.equal(result.results[0].status, "manual_conflict");
    const preserved = db.read("attendance_records", `${STUDENT_A}_2026-12-01`);
    assert.equal(preserved.status, "LATE");
    assert.equal(preserved.inTime, null);
  });
});
