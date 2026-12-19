"use strict";

/**
 * Planner tests for scripts/phone-uniqueness-migration.cjs (Phase 2, Issue 3).
 * Pure-function tests only: no Firebase project is contacted and nothing is
 * written. The migration itself is dry-run by default and was NOT executed
 * against production in Phase 2.
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizePhoneNumber,
  planPhoneMigration,
} = require("../scripts/phone-uniqueness-migration.cjs");

describe("phone migration planner", () => {
  it("mirrors the documented normalization policy", () => {
    assert.equal(normalizePhoneNumber("+91 98765-43210"), "919876543210");
    assert.equal(normalizePhoneNumber(""), "");
    assert.throws(() => normalizePhoneNumber("12345"), /between 7 and 15 digits/);
  });

  it("creates one reservation when users + role doc mirrors agree", () => {
    const plan = planPhoneMigration([
      { collection: "users", id: "u1", data: { uid: "u1", phone: "98765 43210" } },
      { collection: "students", id: "a_student_1", data: { uid: "u1", phone: "9876543210" } },
    ]);
    assert.equal(plan.reservations.length, 1);
    assert.equal(plan.reservations[0].phone, "9876543210");
    assert.equal(plan.reservations[0].ownerUid, "u1");
    assert.equal(plan.reservations[0].sources.length, 2);
    assert.deepEqual(plan.conflicts, []);
    assert.deepEqual(plan.divergent, []);
  });

  it("reports same normalized number across different owners as a conflict (never auto-resolved)", () => {
    const plan = planPhoneMigration([
      { collection: "users", id: "u1", data: { uid: "u1", phone: "+91 98765-43210" } },
      { collection: "teachers", id: "u2", data: { uid: "u2", phone: "919876543210" } },
    ]);
    assert.equal(plan.reservations.length, 0);
    assert.equal(plan.conflicts.length, 1);
    assert.equal(plan.conflicts[0].type, "duplicate-across-owners");
    assert.deepEqual(plan.conflicts[0].ownerUids.sort(), ["u1", "u2"]);
  });

  it("reports divergent mirrors for one owner without reserving either number", () => {
    const plan = planPhoneMigration([
      { collection: "users", id: "u1", data: { uid: "u1", phone: "9000000001" } },
      { collection: "students", id: "a_student_1", data: { uid: "u1", phone: "9000000002" } },
    ]);
    assert.equal(plan.reservations.length, 0);
    assert.equal(plan.divergent.length, 1);
    assert.equal(plan.divergent[0].ownerUid, "u1");
    assert.deepEqual(plan.divergent[0].phones.sort(), ["9000000001", "9000000002"]);
  });

  it("reports students docs without uid as unresolvedOwner instead of guessing the doc ID (B3)", () => {
    const plan = planPhoneMigration([
      { collection: "students", id: "some_student_1", data: { phone: "9000000009" } },
      { collection: "users", id: "u9", data: { uid: "u9", phone: "9000000009" } },
    ]);
    // The studentKey must never become an owner; only the verified users
    // doc can reserve, and the student doc is reported for manual repair.
    assert.equal(plan.unresolvedOwner.length, 1);
    assert.equal(plan.unresolvedOwner[0].id, "some_student_1");
    assert.equal(plan.reservations.length, 1);
    assert.equal(plan.reservations[0].ownerUid, "u9");
    assert.equal(plan.reservations[0].sources.length, 1);
  });

  it("detects existing phone_index foreign ownership and same-owner reservations before apply (B3)", () => {
    const plan = planPhoneMigration(
      [
        { collection: "users", id: "u1", data: { uid: "u1", phone: "9000000001" } },
        { collection: "users", id: "u2", data: { uid: "u2", phone: "9000000002" } },
        { collection: "users", id: "u3", data: { uid: "u3", phone: "9000000003" } },
      ],
      [
        { phone: "9000000001", uid: "someone-else" },
        { phone: "9000000002", uid: "u2" },
        { phone: "9000000999", uid: "ghost-owner" },
      ],
    );
    assert.equal(plan.reservations.length, 1);
    assert.equal(plan.reservations[0].phone, "9000000003");
    assert.equal(plan.alreadyReserved.length, 1);
    assert.equal(plan.alreadyReserved[0].phone, "9000000002");
    assert.equal(plan.conflicts.length, 1);
    assert.equal(plan.conflicts[0].type, "existing-index-foreign-owner");
    assert.equal(plan.indexOrphans.length, 1);
    assert.equal(plan.indexOrphans[0].phone, "9000000999");
  });

  it("lists invalid legacy values and missing phones without inventing numbers", () => {
    const plan = planPhoneMigration([
      { collection: "users", id: "bad1", data: { uid: "bad1", phone: "call-me" } },
      { collection: "users", id: "bad2", data: { uid: "bad2", phone: "123" } },
      { collection: "users", id: "none1", data: { uid: "none1", phone: "" } },
      { collection: "teachers", id: "none2", data: { uid: "none2" } },
    ]);
    assert.equal(plan.reservations.length, 0);
    assert.equal(plan.invalid.length, 2);
    assert.equal(plan.missing.length, 2);
  });
});
