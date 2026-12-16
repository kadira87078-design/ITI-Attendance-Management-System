"use strict";

/**
 * Unit tests for permanent teacher deletion planning:
 * - clean teacher (both docs) deletes teachers+users only
 * - assignments / addition requests / permission requests block with counts
 * - Login ID confirmation required and must match
 * - auth-only reconciliation path (docs gone, Auth remains)
 * - attendance is structurally never part of the plan
 */

process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { planTeacherPermanentDeletion } = require("../src/handlers");

const EMPTY = {
  teacher_assignments: 0,
  student_addition_requests: 0,
  attendance_permission_requests: 0,
};

describe("planTeacherPermanentDeletion", () => {
  it("plans teachers+users deletion for a clean teacher", () => {
    const plan = planTeacherPermanentDeletion({
      teacherExists: true,
      userExists: true,
      authExists: true,
      loginId: "FITS@2035",
      expectedLoginId: "fits@2035",
      referenceCounts: { ...EMPTY },
    });
    assert.deepEqual(plan.collectionsToDelete, ["teachers", "users"]);
    assert.equal(plan.authOnly, false);
    assert.ok(!plan.collectionsToDelete.includes("attendance_records"));
  });

  it("blocks when assignments reference the teacher, with counts", () => {
    assert.throws(
      () =>
        planTeacherPermanentDeletion({
          teacherExists: true,
          userExists: true,
          authExists: true,
          loginId: "FITS@2035",
          expectedLoginId: "FITS@2035",
          referenceCounts: { ...EMPTY, teacher_assignments: 2 },
        }),
      /2 teacher assignment\(s\)/,
    );
  });

  it("blocks on student-addition and attendance-permission requests", () => {
    assert.throws(
      () =>
        planTeacherPermanentDeletion({
          teacherExists: true,
          userExists: true,
          authExists: true,
          loginId: "FITS@2035",
          expectedLoginId: "FITS@2035",
          referenceCounts: { ...EMPTY, student_addition_requests: 1, attendance_permission_requests: 3 },
        }),
      /1 student addition request\(s\), 3 attendance permission request\(s\)/,
    );
  });

  it("refuses missing or mismatched Login ID confirmation", () => {
    assert.throws(
      () =>
        planTeacherPermanentDeletion({
          teacherExists: true,
          userExists: true,
          authExists: true,
          loginId: "FITS@2035",
          referenceCounts: { ...EMPTY },
        }),
      /confirmation is required/,
    );
    assert.throws(
      () =>
        planTeacherPermanentDeletion({
          teacherExists: true,
          userExists: true,
          authExists: true,
          loginId: "FITS@2035",
          expectedLoginId: "RACS@2036",
          referenceCounts: { ...EMPTY },
        }),
      /does not match/,
    );
  });

  it("legacy teacher without Login ID confirms via Teacher ID fallback", () => {
    const plan = planTeacherPermanentDeletion({
      teacherExists: true,
      userExists: true,
      authExists: true,
      loginId: null,
      expectedLoginId: "t-legacy-1",
      fallbackIdentifiers: ["T-LEGACY-1", "legacy@iti.edu"],
      referenceCounts: { ...EMPTY },
    });
    assert.deepEqual(plan.collectionsToDelete, ["teachers", "users"]);
  });

  it("legacy fallback mismatch is refused", () => {
    assert.throws(
      () =>
        planTeacherPermanentDeletion({
          teacherExists: true,
          userExists: true,
          authExists: true,
          loginId: null,
          expectedLoginId: "WRONG@9999",
          fallbackIdentifiers: ["T-LEGACY-1"],
          referenceCounts: { ...EMPTY },
        }),
      /Confirmation does not match/,
    );
  });

  it("refuses when the record has no Login ID to confirm against", () => {
    assert.throws(
      () =>
        planTeacherPermanentDeletion({
          teacherExists: true,
          userExists: true,
          authExists: true,
          loginId: null,
          expectedLoginId: "FITS@2035",
          referenceCounts: { ...EMPTY },
        }),
      /Login ID is missing/,
    );
  });

  it("auth-only reconciliation when docs are gone but Auth remains", () => {
    const plan = planTeacherPermanentDeletion({
      teacherExists: false,
      userExists: false,
      authExists: true,
      loginId: null,
      expectedLoginId: "FITS@2035",
      referenceCounts: { ...EMPTY },
    });
    assert.deepEqual(plan.collectionsToDelete, []);
    assert.equal(plan.authOnly, true);
  });

  it("auth-only path is still blocked by surviving references", () => {
    assert.throws(
      () =>
        planTeacherPermanentDeletion({
          teacherExists: false,
          userExists: false,
          authExists: true,
          loginId: null,
          expectedLoginId: "FITS@2035",
          referenceCounts: { ...EMPTY, teacher_assignments: 1 },
        }),
      /still reference this teacher/,
    );
  });

  it("throws not-found when teacher, user and Auth are all absent", () => {
    assert.throws(
      () =>
        planTeacherPermanentDeletion({
          teacherExists: false,
          userExists: false,
          authExists: false,
          loginId: null,
          expectedLoginId: "FITS@2035",
          referenceCounts: { ...EMPTY },
        }),
      /Teacher not found/,
    );
  });
});
