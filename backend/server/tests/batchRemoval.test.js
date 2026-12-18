"use strict";

/**
 * Static regression tests for the batch-removal work on the backend:
 * the "Trade and Batch must be provided together" rule was relaxed so
 * that trade is required for assignments and batch is optional (when
 * supplied it must exist and belong to the trade).
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const serverSrc = readFileSync(join(__dirname, "..", "src", "handlers.js"), "utf8");
const createStudentSrc = readFileSync(
  join(__dirname, "..", "..", "functions", "src", "students", "createStudent.ts"),
  "utf8"
);
const updateStudentSrc = readFileSync(
  join(__dirname, "..", "..", "functions", "src", "students", "updateStudent.ts"),
  "utf8"
);
const assignTargetSrc = readFileSync(
  join(__dirname, "..", "..", "functions", "src", "students", "assignStudentToTrade.ts"),
  "utf8"
);

describe("backend trade/batch pair rule relaxation", () => {
  it("no longer enforces the old all-or-nothing pair rule", () => {
    assert.ok(!serverSrc.includes("Trade and Batch must be provided together"));
    assert.ok(!createStudentSrc.includes("Trade and Batch must be provided together"));
    assert.ok(!updateStudentSrc.includes("Trade and Batch must be provided together"));
  });

  it("requires a trade for student assignment targets", () => {
    assert.ok(serverSrc.includes("Trade is required for assignment."));
    assert.ok(assignTargetSrc.includes("Trade is required for assignment."));
  });

  it("batch is validated only when supplied", () => {
    // resolveAssignmentTarget in the server still checks the batch doc
    // when one is supplied.
    assert.ok(serverSrc.includes('if (isNonEmptyString(data && data.batchId))'));
    // The functions mirror still guards a supplied batch.
    assert.ok(assignTargetSrc.includes("Batch not found."));
  });
});
