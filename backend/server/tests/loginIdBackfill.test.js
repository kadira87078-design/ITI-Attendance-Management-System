"use strict";

/**
 * Planner tests for scripts/student-loginid-backfill.cjs (Phase 7).
 * Pure-function tests only: no Firebase project is contacted and the
 * migration itself was NOT executed in this phase (dry-run default,
 * env-gated apply, prepared for a future approved window).
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  expectedLoginId,
  planLoginIdBackfill,
} = require("../scripts/student-loginid-backfill.cjs");

const TRADE_IDS = ["ELEC", "RACS"];

const stu = (id, data) => ({ id, data });
const usr = (id, data) => ({ id, data: { uid: id, ...data } });

describe("expectedLoginId", () => {
  it("builds ROLL+TRADE@LMIT upper-case, null when a component is missing", () => {
    assert.equal(expectedLoginId("9601", "ELEC"), "9601ELEC@LMIT");
    assert.equal(expectedLoginId("9601", "elec"), "9601ELEC@LMIT");
    assert.equal(expectedLoginId("", "ELEC"), null);
    assert.equal(expectedLoginId("9601", ""), null);
  });
});

describe("planLoginIdBackfill", () => {
  it("plans a fill for an assigned student missing loginId (student + users mirror)", () => {
    const plan = planLoginIdBackfill({
      students: [stu("a_9601", { uid: "u1", rollNumber: "9601", tradeId: "elec" })],
      users: [usr("u1", { role: "STUDENT" })],
      tradeIds: TRADE_IDS,
    });
    assert.equal(plan.actions.length, 1);
    assert.equal(plan.actions[0].loginId, "9601ELEC@LMIT");
    assert.equal(plan.actions[0].writeStudent, true);
    assert.equal(plan.actions[0].writeUsers, true);
  });

  it("preserves an existing valid loginId (alreadyCorrect, no writes)", () => {
    const plan = planLoginIdBackfill({
      students: [stu("a_9601", { uid: "u1", rollNumber: "9601", tradeId: "ELEC", loginId: "9601ELEC@LMIT" })],
      users: [usr("u1", { role: "STUDENT", loginId: "9601ELEC@LMIT" })],
      tradeIds: TRADE_IDS,
    });
    assert.equal(plan.actions.length, 0);
    assert.equal(plan.alreadyCorrect.length, 1);
  });

  it("reports divergent existing loginId for manual review without overwriting", () => {
    const plan = planLoginIdBackfill({
      students: [stu("a_9601", { uid: "u1", rollNumber: "9601", tradeId: "ELEC", loginId: "LEGACY1@LMIT" })],
      users: [usr("u1", { role: "STUDENT", loginId: "LEGACY1@LMIT" })],
      tradeIds: TRADE_IDS,
    });
    assert.equal(plan.actions.length, 0);
    assert.equal(plan.divergent.length, 1);
    assert.equal(plan.divergent[0].existingLoginId, "LEGACY1@LMIT");
  });

  it("handles missing roll, unassigned, inconsistent-unassigned, unknown trade", () => {
    const plan = planLoginIdBackfill({
      students: [
        stu("s1", { uid: "u1", tradeId: "ELEC" }),
        stu("s2", { uid: "u2", rollNumber: "9602", tradeId: "" }),
        stu("s3", { uid: "u3", rollNumber: "9603", tradeId: "", loginId: "9603@LMIT" }),
        stu("s4", { uid: "u4", rollNumber: "9604", tradeId: "NOPE" }),
      ],
      users: [],
      tradeIds: TRADE_IDS,
    });
    assert.equal(plan.missingStudentId.length, 1);
    assert.equal(plan.unassigned.length, 1);
    assert.equal(plan.inconsistentUnassigned.length, 1);
    assert.equal(plan.unknownTrade.length, 1);
    assert.equal(plan.actions.length, 0);
  });

  it("skips students without verified uid ownership", () => {
    const plan = planLoginIdBackfill({
      students: [stu("a_9601", { rollNumber: "9601", tradeId: "ELEC" })],
      users: [],
      tradeIds: TRADE_IDS,
    });
    assert.equal(plan.unresolvedOwner.length, 1);
    assert.equal(plan.actions.length, 0);
  });

  it("detects duplicate candidate Login IDs as conflicts", () => {
    const plan = planLoginIdBackfill({
      students: [
        stu("a_9601", { uid: "u1", rollNumber: "9601", tradeId: "ELEC" }),
        stu("b_9601", { uid: "u2", rollNumber: "9601", tradeId: "elec" }),
      ],
      users: [],
      tradeIds: TRADE_IDS,
    });
    assert.equal(plan.actions.length, 0);
    assert.equal(plan.conflicts.length, 1);
    assert.equal(plan.conflicts[0].loginId, "9601ELEC@LMIT");
  });
});
