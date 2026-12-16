/**
 * Unit tests for trade/batch permanent-deletion planning and holiday
 * request validation (Cloud Functions mirror). Firebase Admin SDK is
 * mocked; only the pure plan/validate helpers are exercised here — the
 * handlers themselves are covered against the emulator via the canonical
 * Express backend test-suite.
 */
jest.mock("../src/utils/admin", () => ({
  adminAuth: { getUser: jest.fn() },
  adminDb: { collection: jest.fn(), batch: jest.fn() },
}));

import {
  planTradePermanentDeletion,
} from "../src/trades/permanentDeleteTrade";
import {
  planBatchPermanentDeletion,
} from "../src/classes/permanentDeleteBatch";
import {
  validateHolidayRequestInput,
} from "../src/holidays/holidayRequests";
import { requirePrincipal, requireTeacherOrStudent } from "../src/utils/authz";

const EMPTY = {
  batches: 0,
  students: 0,
  teachers: 0,
  teacher_assignments: 0,
  student_addition_requests: 0,
  attendance_records: 0,
};

describe("planTradePermanentDeletion (mirror)", () => {
  it("allows an unreferenced trade", () => {
    expect(
      planTradePermanentDeletion({
        tradeExists: true,
        tradeCode: "FITS",
        expectedTradeCode: "FITS",
        referenceCounts: EMPTY,
      }),
    ).toEqual({ collectionsToDelete: ["trades"], tradeId: "FITS" });
  });

  it("blocks on historical attendance", () => {
    expect(() =>
      planTradePermanentDeletion({
        tradeExists: true,
        tradeCode: "FITS",
        expectedTradeCode: "FITS",
        referenceCounts: { ...EMPTY, attendance_records: 4 },
      }),
    ).toThrow(/historical attendance record/);
  });

  it("refuses confirmation mismatch", () => {
    expect(() =>
      planTradePermanentDeletion({
        tradeExists: true,
        tradeCode: "FITS",
        expectedTradeCode: "RACS",
        referenceCounts: EMPTY,
      }),
    ).toThrow(/does not match/);
  });
});

describe("planBatchPermanentDeletion (mirror)", () => {
  it("blocks on referencing students", () => {
    expect(() =>
      planBatchPermanentDeletion({
        batchExists: true,
        batchId: "B1",
        expectedBatchId: "B1",
        referenceCounts: { students: 2 },
      }),
    ).toThrow(/2 student/);
  });

  it("allows an unreferenced batch", () => {
    expect(
      planBatchPermanentDeletion({
        batchExists: true,
        batchId: "B1",
        expectedBatchId: "B1",
        referenceCounts: {},
      }).collectionsToDelete,
    ).toEqual(["batches"]);
  });
});

describe("holiday request validation + guards (mirror)", () => {
  const future = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);

  it("accepts a valid future range", () => {
    const v = validateHolidayRequestInput({
      fromDate: future(3),
      toDate: future(4),
      reason: "Festival",
      tradeId: "fits",
    });
    expect(v.tradeId).toBe("FITS");
  });

  it("rejects past dates", () => {
    expect(() =>
      validateHolidayRequestInput({ fromDate: "2020-01-01", toDate: "2020-01-01", reason: "x" }),
    ).toThrow(/future date/);
  });

  it("ADMIN cannot submit and cannot decide; PRINCIPAL decides", () => {
    const admin = { uid: "a1", email: null, role: "ADMIN" as const, status: "ACTIVE" as const };
    const principal = { uid: "p1", email: null, role: "PRINCIPAL" as const, status: "ACTIVE" as const };
    const student = { uid: "s1", email: null, role: "STUDENT" as const, status: "ACTIVE" as const };
    expect(() => requireTeacherOrStudent(admin)).toThrow(/Insufficient permissions/);
    expect(() => requireTeacherOrStudent(student)).not.toThrow();
    expect(() => requirePrincipal(admin)).toThrow(/Insufficient permissions/);
    expect(() => requirePrincipal(principal)).not.toThrow();
  });
});
