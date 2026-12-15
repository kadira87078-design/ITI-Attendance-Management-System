"use strict";

/**
 * Unit tests for the Database live-view row sanitizers. They must expose
 * only allowlisted business fields — never credentials, tokens, hashes or
 * other internal metadata present on the source documents.
 */

process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  databaseStudentRow,
  databaseTeacherRow,
  databaseTradeRow,
  databaseBatchRow,
  databaseAttendanceRow,
  databaseAuditRow,
  databaseDeviceRow,
} = require("../src/handlers");

describe("database view sanitizers", () => {
  it("student row exposes business fields only", () => {
    const row = databaseStudentRow("u1", {
      uid: "u1", name: "Asha", rollNumber: "001", loginId: "001FITS@LMIT",
      tradeId: "FITS", batchId: "BATCH-2", status: "ACTIVE", email: "a@b.edu",
      phone: "123", deviceUserId: "AT1",
      passwordHash: "SECRET", token: "SECRET", internalNote: "SECRET",
    });
    assert.equal(row.rollNumber, "001");
    assert.equal(row.loginId, "001FITS@LMIT");
    for (const forbidden of ["passwordHash", "token", "internalNote"]) {
      assert.ok(!(forbidden in row), forbidden);
    }
    assert.ok(!JSON.stringify(row).includes("SECRET"));
  });

  it("teacher row exposes login identity without secrets", () => {
    const row = databaseTeacherRow("t1", {
      uid: "t1", teacherId: "T-9", joiningYear: 2022, loginId: "FITS@2022",
      name: "Teach", email: "t@b.edu", tradeId: "FITS", status: "ACTIVE",
      deviceKeyHash: "SECRET",
    });
    assert.equal(row.loginId, "FITS@2022");
    assert.ok(!("deviceKeyHash" in row));
  });

  it("attendance row keeps daily identity and null punch passthrough", () => {
    const row = databaseAttendanceRow("s1_2026-12-12", {
      studentUid: "s1", studentName: "Asha", rollNumber: "001", tradeId: "FITS",
      batchId: "BATCH-2", date: "2026-12-12", status: "PRESENT",
      checkInTime: "09:10:00", checkOutTime: null, source: "MACHINE",
      ingestion: "EXCEL_SYNC",
    });
    assert.equal(row.id, "s1_2026-12-12");
    assert.equal(row.checkOutTime, null);
    assert.ok(!("ingestion" in row));
  });

  it("audit row truncates long details", () => {
    const row = databaseAuditRow("a1", {
      actorUid: "admin", targetUid: "x", action: "USER_CREATED",
      details: { blob: "x".repeat(1000) },
      createdAt: null,
    });
    assert.ok(row.details.length <= 302);
    assert.ok(row.details.endsWith("…"));
  });

  it("device row never exposes key material", () => {
    const row = databaseDeviceRow("essl-pc-demo", {
      purpose: "EXCEL_SYNC",
      isActive: true,
      name: "Office PC",
      location: "Lab 1",
      deviceKeyHash: "SECRET_HASH",
      key: "SECRET_KEY",
    });
    assert.deepEqual(Object.keys(row).sort(), ["id", "isActive", "location", "name", "purpose"].sort());
    assert.ok(!JSON.stringify(row).includes("SECRET"));
    assert.equal(row.isActive, true);
  });

  it("trade and batch rows are minimal", () => {
    assert.deepEqual(
      Object.keys(databaseTradeRow("FITS", { code: "FITS", name: "Fitter", secret: 1 })).sort(),
      ["capacity", "code", "fullName", "id", "level", "name", "status"].sort(),
    );
    assert.deepEqual(
      Object.keys(databaseBatchRow("B1", { name: "Batch 1" })).sort(),
      ["academicYear", "id", "name", "status", "tradeId"].sort(),
    );
  });
});
