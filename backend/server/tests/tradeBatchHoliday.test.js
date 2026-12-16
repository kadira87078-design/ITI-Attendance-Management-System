"use strict";

/**
 * Unit tests for trade/batch permanent-deletion planning, holiday-request
 * validation, and role guards:
 * - any reference (above all historical attendance) blocks permanent
 *   deletion, with the blocking counts explained
 * - confirmation-code mismatch refuses deletion
 * - TEACHER/STUDENT may submit holiday requests; ADMIN/PRINCIPAL may not;
 *   only PRINCIPAL may decide (ADMIN explicitly rejected)
 * - Database Live View handlers deny TEACHER/STUDENT callers
 */

process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  planTradePermanentDeletion,
  planBatchPermanentDeletion,
  validateHolidayRequestInput,
  getDatabaseOverview,
  listDatabaseRecords,
} = require("../src/handlers");
const { requirePrincipal, requireTeacherOrStudent } = require("../src/authz");

const EMPTY_TRADE_COUNTS = {
  batches: 0,
  students: 0,
  teachers: 0,
  teacher_assignments: 0,
  student_addition_requests: 0,
  attendance_records: 0,
};

describe("planTradePermanentDeletion", () => {
  it("allows deletion of an unreferenced trade (trade doc only)", () => {
    const plan = planTradePermanentDeletion({
      tradeExists: true,
      tradeCode: "FITS",
      expectedTradeCode: "fits",
      referenceCounts: { ...EMPTY_TRADE_COUNTS },
    });
    assert.deepEqual(plan.collectionsToDelete, ["trades"]);
    assert.ok(!plan.collectionsToDelete.includes("attendance_records"));
  });

  it("blocks deletion when historical attendance references the trade", () => {
    assert.throws(
      () =>
        planTradePermanentDeletion({
          tradeExists: true,
          tradeCode: "FITS",
          expectedTradeCode: "FITS",
          referenceCounts: { ...EMPTY_TRADE_COUNTS, attendance_records: 12 },
        }),
      /cannot be permanently deleted.*12 historical attendance record/,
    );
  });

  it("blocks deletion with all live reference counts explained", () => {
    assert.throws(
      () =>
        planTradePermanentDeletion({
          tradeExists: true,
          tradeCode: "FITS",
          expectedTradeCode: "FITS",
          referenceCounts: { ...EMPTY_TRADE_COUNTS, batches: 2, students: 5, teachers: 1 },
        }),
      /2 batch record\(s\), 5 student\(s\), 1 teacher\(s\)/,
    );
  });

  it("refuses a mismatched or missing confirmation code", () => {
    assert.throws(
      () =>
        planTradePermanentDeletion({
          tradeExists: true,
          tradeCode: "FITS",
          expectedTradeCode: "RACS",
          referenceCounts: { ...EMPTY_TRADE_COUNTS },
        }),
      /does not match/,
    );
    assert.throws(
      () =>
        planTradePermanentDeletion({
          tradeExists: true,
          tradeCode: "FITS",
          referenceCounts: { ...EMPTY_TRADE_COUNTS },
        }),
      /confirmation is required/,
    );
  });

  it("throws not-found for a missing trade", () => {
    assert.throws(
      () =>
        planTradePermanentDeletion({
          tradeExists: false,
          tradeCode: "NOPE",
          expectedTradeCode: "NOPE",
          referenceCounts: { ...EMPTY_TRADE_COUNTS },
        }),
      /Trade not found/,
    );
  });
});

describe("planBatchPermanentDeletion", () => {
  it("allows deletion of an unreferenced batch (batch doc only)", () => {
    const plan = planBatchPermanentDeletion({
      batchExists: true,
      batchId: "FITS_BATCH_1",
      expectedBatchId: "FITS_BATCH_1",
      referenceCounts: { students: 0, teachers: 0, teacher_assignments: 0, student_addition_requests: 0, attendance_records: 0 },
    });
    assert.deepEqual(plan.collectionsToDelete, ["batches"]);
  });

  it("blocks deletion when students or attendance reference the batch", () => {
    assert.throws(
      () =>
        planBatchPermanentDeletion({
          batchExists: true,
          batchId: "FITS_BATCH_1",
          expectedBatchId: "FITS_BATCH_1",
          referenceCounts: { students: 3, teachers: 0, teacher_assignments: 0, student_addition_requests: 0, attendance_records: 9 },
        }),
      /3 student\(s\), 9 historical attendance record/,
    );
  });

  it("refuses a mismatched confirmation ID", () => {
    assert.throws(
      () =>
        planBatchPermanentDeletion({
          batchExists: true,
          batchId: "FITS_BATCH_1",
          expectedBatchId: "OTHER",
          referenceCounts: {},
        }),
      /does not match/,
    );
  });
});

function futureDate(daysAhead) {
  return new Date(Date.now() + daysAhead * 86400000).toISOString().slice(0, 10);
}

describe("validateHolidayRequestInput", () => {
  it("accepts a valid future range and normalises the trade", () => {
    const v = validateHolidayRequestInput({
      fromDate: futureDate(7),
      toDate: futureDate(9),
      reason: "  Family function  ",
      tradeId: " fits ",
    });
    assert.equal(v.tradeId, "FITS");
    assert.equal(v.reason, "Family function");
  });

  it("rejects past dates, inverted ranges, over-long ranges and blank reasons", () => {
    assert.throws(
      () => validateHolidayRequestInput({ fromDate: "2020-01-01", toDate: "2020-01-02", reason: "x" }),
      /today or a future date/,
    );
    assert.throws(
      () => validateHolidayRequestInput({ fromDate: futureDate(9), toDate: futureDate(7), reason: "x" }),
      /cannot be before/,
    );
    assert.throws(
      () => validateHolidayRequestInput({ fromDate: futureDate(1), toDate: futureDate(60), reason: "x" }),
      /cannot exceed 31 days/,
    );
    assert.throws(
      () => validateHolidayRequestInput({ fromDate: futureDate(1), toDate: futureDate(2), reason: "  " }),
      /Reason is required/,
    );
  });
});

describe("holiday role guards", () => {
  const as = (role) => ({ uid: "u1", role, status: "ACTIVE" });

  it("TEACHER and STUDENT may submit; ADMIN and PRINCIPAL may not", () => {
    assert.equal(requireTeacherOrStudent(as("TEACHER")).role, "TEACHER");
    assert.equal(requireTeacherOrStudent(as("STUDENT")).role, "STUDENT");
    assert.throws(() => requireTeacherOrStudent(as("ADMIN")), /Insufficient permissions/);
    assert.throws(() => requireTeacherOrStudent(as("PRINCIPAL")), /Insufficient permissions/);
  });

  it("only PRINCIPAL may decide; ADMIN is explicitly rejected", () => {
    assert.equal(requirePrincipal(as("PRINCIPAL")).role, "PRINCIPAL");
    assert.throws(() => requirePrincipal(as("ADMIN")), /Insufficient permissions/);
    assert.throws(() => requirePrincipal(as("TEACHER")), /Insufficient permissions/);
    assert.throws(() => requirePrincipal(as("STUDENT")), /Insufficient permissions/);
  });
});

describe("database live-view guards", () => {
  const ctxFor = (role) => ({
    data: {},
    requireAnyAuthenticated: async () => ({ uid: "u1", role, status: "ACTIVE" }),
  });

  it("denies TEACHER callers on both database endpoints", async () => {
    await assert.rejects(getDatabaseOverview(ctxFor("TEACHER")), /Insufficient permissions/);
    await assert.rejects(
      listDatabaseRecords({ ...ctxFor("STUDENT"), data: { collection: "students" } }),
      /Insufficient permissions/,
    );
  });
});
