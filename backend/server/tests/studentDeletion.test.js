"use strict";

/**
 * Unit tests for permanent student deletion planning + Auth removal:
 * - correct document set selected by verified UID existence (never name)
 * - expected roll number mismatch refuses deletion
 * - missing student is a not-found, never a silent success
 * - Auth user-not-found is tolerated (idempotent retry), other Auth
 *   failures propagate so the caller can report partial failure instead
 *   of success. Attendance preservation is structural: the plan never
 *   includes attendance_records.
 */

process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  planStudentPermanentDeletion,
  removeStudentAuthUser,
} = require("../src/handlers");

describe("planStudentPermanentDeletion", () => {
  it("plans students+users deletion when both exist", () => {
    const plan = planStudentPermanentDeletion({
      studentExists: true,
      userExists: true,
      rollNumber: "DEL001",
      expectedRollNumber: "del001",
    });
    assert.deepEqual(plan.collectionsToDelete, ["students", "users"]);
    assert.equal(plan.rollNumber, "DEL001");
    assert.ok(!plan.collectionsToDelete.includes("attendance_records"));
  });

  it("plans partial states for retry-after-partial-failure", () => {
    assert.deepEqual(
      planStudentPermanentDeletion({ studentExists: false, userExists: true, rollNumber: null, expectedRollNumber: undefined })
        .collectionsToDelete,
      ["users"],
    );
    assert.deepEqual(
      planStudentPermanentDeletion({ studentExists: true, userExists: false, rollNumber: "X1" })
        .collectionsToDelete,
      ["students"],
    );
  });

  it("throws not-found when neither document exists", () => {
    assert.throws(
      () => planStudentPermanentDeletion({ studentExists: false, userExists: false, rollNumber: null }),
      /Student not found/,
    );
  });

  it("refuses deletion when the expected roll number does not match", () => {
    assert.throws(
      () =>
        planStudentPermanentDeletion({
          studentExists: true,
          userExists: true,
          rollNumber: "DEL001",
          expectedRollNumber: "OTHER9",
        }),
      /does not match/,
    );
  });

  it("accepts a missing expected roll number (UID-verified callers)", () => {
    const plan = planStudentPermanentDeletion({
      studentExists: true,
      userExists: true,
      rollNumber: "DEL001",
    });
    assert.equal(plan.rollNumber, "DEL001");
  });
});

describe("removeStudentAuthUser", () => {
  it("reports success when the Auth user is deleted", async () => {
    const auth = { deleteUser: async () => undefined };
    assert.deepEqual(await removeStudentAuthUser(auth, "u1"), { alreadyGone: false });
  });

  it("tolerates auth/user-not-found (idempotent retry)", async () => {
    const auth = {
      deleteUser: async () => {
        const err = new Error("no user");
        err.code = "auth/user-not-found";
        throw err;
      },
    };
    assert.deepEqual(await removeStudentAuthUser(auth, "u1"), { alreadyGone: true });
  });

  it("propagates other Auth failures (partial-failure path)", async () => {
    const auth = {
      deleteUser: async () => {
        const err = new Error("backend unavailable");
        err.code = "auth/internal-error";
        throw err;
      },
    };
    await assert.rejects(removeStudentAuthUser(auth, "u1"), /backend unavailable/);
  });
});
