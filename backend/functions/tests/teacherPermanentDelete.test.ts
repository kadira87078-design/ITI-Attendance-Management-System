/**
 * Unit tests for permanentDeleteTeacher planning (Cloud Functions mirror).
 * Firebase Admin SDK is mocked; pure plan helper + unauthenticated guard.
 */
jest.mock("../src/utils/admin", () => ({
  adminAuth: { getUser: jest.fn(), deleteUser: jest.fn() },
  adminDb: { collection: jest.fn(), batch: jest.fn() },
}));

import {
  permanentDeleteTeacher,
  planTeacherPermanentDeletion,
} from "../src/teachers/permanentDeleteTeacher";

const EMPTY = {
  teacher_assignments: 0,
  student_addition_requests: 0,
  attendance_permission_requests: 0,
};

describe("planTeacherPermanentDeletion (mirror)", () => {
  it("plans teachers+users for a clean teacher (case-insensitive Login ID)", () => {
    const plan = planTeacherPermanentDeletion({
      teacherExists: true,
      userExists: true,
      authExists: true,
      loginId: "FITS@2035",
      expectedLoginId: "fits@2035",
      referenceCounts: EMPTY,
    });
    expect(plan.collectionsToDelete).toEqual(["teachers", "users"]);
    expect(plan.authOnly).toBe(false);
  });

  it("blocks with counts when assignments remain", () => {
    expect(() =>
      planTeacherPermanentDeletion({
        teacherExists: true,
        userExists: true,
        authExists: true,
        loginId: "FITS@2035",
        expectedLoginId: "FITS@2035",
        referenceCounts: { ...EMPTY, teacher_assignments: 1 },
      }),
    ).toThrow(/1 teacher assignment/);
  });

  it("legacy teacher without Login ID confirms via Teacher ID fallback", () => {
    const plan = planTeacherPermanentDeletion({
      teacherExists: true,
      userExists: true,
      authExists: true,
      loginId: null,
      expectedLoginId: "t-legacy-1",
      fallbackIdentifiers: ["T-LEGACY-1"],
      referenceCounts: EMPTY,
    });
    expect(plan.collectionsToDelete).toEqual(["teachers", "users"]);
  });

  it("supports the auth-only reconciliation path", () => {
    const plan = planTeacherPermanentDeletion({
      teacherExists: false,
      userExists: false,
      authExists: true,
      loginId: null,
      expectedLoginId: "FITS@2035",
      referenceCounts: EMPTY,
    });
    expect(plan.authOnly).toBe(true);
    expect(plan.collectionsToDelete).toEqual([]);
  });

  it("throws not-found when nothing exists", () => {
    expect(() =>
      planTeacherPermanentDeletion({
        teacherExists: false,
        userExists: false,
        authExists: false,
        loginId: null,
        expectedLoginId: "FITS@2035",
        referenceCounts: EMPTY,
      }),
    ).toThrow(/Teacher not found/);
  });
});

describe("permanentDeleteTeacher (mirror)", () => {
  it("rejects unauthenticated requests", async () => {
    await expect(
      permanentDeleteTeacher.run({ auth: null, data: { teacherUid: "t1" } } as any),
    ).rejects.toThrow("Authentication required.");
  });
});
