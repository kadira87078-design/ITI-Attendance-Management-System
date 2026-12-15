/**
 * Unit tests for attendance validation (attendance/validateAttendance.ts)
 * and duplicate prevention (attendance/preventDuplicates.ts).
 * Firestore is mocked for the duplicate checks.
 */

jest.mock("../src/utils/admin", () => ({
  adminDb: {
    collection: jest.fn(),
  },
}));

import {
  validateAttendanceInput,
  isValidDateString,
  ATTENDANCE_STATUSES,
} from "../src/attendance/validateAttendance";
import { hasDuplicateAttendance } from "../src/attendance/preventDuplicates";
import { adminDb } from "../src/utils/admin";

const mockedDb = adminDb as unknown as { collection: jest.Mock };

describe("ATTENDANCE_STATUSES", () => {
  it("defines PRESENT, ABSENT, LATE, HALF_DAY", () => {
    expect(ATTENDANCE_STATUSES).toEqual(["PRESENT", "ABSENT", "LATE", "HALF_DAY"]);
  });
});

describe("isValidDateString", () => {
  it("accepts valid calendar dates", () => {
    expect(isValidDateString("2024-01-15")).toBe(true);
    expect(isValidDateString("2024-02-29")).toBe(true); // leap year
  });

  it("rejects invalid formats and impossible dates", () => {
    expect(isValidDateString("2024-13-01")).toBe(false);
    expect(isValidDateString("2024-02-30")).toBe(false);
    expect(isValidDateString("not-a-date")).toBe(false);
    expect(isValidDateString("2024-1-5")).toBe(false);
    expect(isValidDateString("")).toBe(false);
  });
});

describe("validateAttendanceInput", () => {
  const valid = {
    studentUid: "stu_123",
    date: "2024-03-10",
    subjectId: "sub_math",
    status: "PRESENT",
    markedBy: "tch_456",
  };

  it("accepts and normalizes a valid record", () => {
    const result = validateAttendanceInput({ ...valid, notes: "Late bus" });
    expect(result.studentUid).toBe("stu_123");
    expect(result.date).toBe("2024-03-10");
    expect(result.status).toBe("PRESENT");
    expect(result.notes).toBe("Late bus");
    expect(result.classGroupId).toBeUndefined();
    // Daily model: subjects are not stored.
    expect(result.subjectId).toBeNull();
  });

  it("accepts all allowed statuses", () => {
    for (const status of ATTENDANCE_STATUSES) {
      expect(() => validateAttendanceInput({ ...valid, status })).not.toThrow();
    }
  });

  it("rejects missing or invalid studentUid", () => {
    expect(() => validateAttendanceInput({ ...valid, studentUid: "" })).toThrow("studentUid");
    expect(() => validateAttendanceInput({ ...valid, studentUid: "ab" })).toThrow("studentUid");
  });

  it("rejects invalid dates", () => {
    expect(() => validateAttendanceInput({ ...valid, date: "2024-02-30" })).toThrow("date");
    expect(() => validateAttendanceInput({ ...valid, date: "2024-13-01" })).toThrow("date");
  });

  it("accepts missing subjectId (daily model)", () => {
    expect(() => validateAttendanceInput({ ...valid, subjectId: "" })).not.toThrow();
    expect(validateAttendanceInput({ ...valid, subjectId: "" }).subjectId).toBeNull();
  });

  it("rejects invalid status", () => {
    expect(() => validateAttendanceInput({ ...valid, status: "EXCUSED" as any })).toThrow("status");
  });

  it("rejects missing markedBy", () => {
    expect(() => validateAttendanceInput({ ...valid, markedBy: "" })).toThrow("markedBy");
  });
});

describe("hasDuplicateAttendance", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns false when no matching record exists", async () => {
    mockedDb.collection.mockReturnValue({
      where: jest.fn().mockReturnThis(),
      get: jest.fn(async () => ({ docs: [] })),
    });
    expect(
      await hasDuplicateAttendance({ studentUid: "s1", date: "2024-03-10", subjectId: "sub1" }),
    ).toBe(false);
  });

  it("returns true when a matching record exists", async () => {
    mockedDb.collection.mockReturnValue({
      where: jest.fn().mockReturnThis(),
      get: jest.fn(async () => ({
        docs: [{ id: "rec-1", data: () => ({ studentUid: "s1", date: "2024-03-10", subjectId: "sub1" }) }],
      })),
    });
    expect(
      await hasDuplicateAttendance({ studentUid: "s1", date: "2024-03-10", subjectId: "sub1" }),
    ).toBe(true);
  });

  it("respects excludeRecordId", async () => {
    mockedDb.collection.mockReturnValue({
      where: jest.fn().mockReturnThis(),
      get: jest.fn(async () => ({
        docs: [{ id: "rec-1", data: () => ({ studentUid: "s1", date: "2024-03-10", subjectId: "sub1" }) }],
      })),
    });
    expect(
      await hasDuplicateAttendance({
        studentUid: "s1",
        date: "2024-03-10",
        subjectId: "sub1",
        excludeRecordId: "rec-1",
      }),
    ).toBe(false);
  });

  it("ignores subjectId: any record that day is a duplicate (daily model)", async () => {
    mockedDb.collection.mockReturnValue({
      where: jest.fn().mockReturnThis(),
      get: jest.fn(async () => ({
        docs: [
          { id: "rec-1", data: () => ({ studentUid: "s1", date: "2024-03-10", subjectId: "other" }) },
        ],
      })),
    });
    expect(
      await hasDuplicateAttendance({ studentUid: "s1", date: "2024-03-10", subjectId: "sub1" }),
    ).toBe(true);
  });
});
