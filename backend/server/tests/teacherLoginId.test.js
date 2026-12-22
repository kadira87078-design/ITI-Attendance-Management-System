"use strict";

/**
 * Unit tests for the teacher Login ID format {Trade}{DDMMYYYY}@LMIT.
 * resolveTeacherLoginId is pure; no Firestore/Auth calls are made.
 */

// Keep the Admin SDK in emulator mode so requiring handlers.js never needs
// production credentials (same pattern as credentials.test.js).
process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { resolveTeacherLoginId } = require("../src/handlers");

describe("resolveTeacherLoginId", () => {
  it("builds {Trade}{DDMMYYYY}@LMIT from trade and joining date", () => {
    assert.deepEqual(
      resolveTeacherLoginId({ tradeId: "ELECTRICAL", joiningDate: "2026-06-15" }),
      {
        canonicalTradeId: "ELECTRICAL",
        joiningYear: 2026,
        joiningDateCompact: "15062026",
        loginId: "ELECTRICAL15062026@LMIT",
      },
    );
    assert.equal(
      resolveTeacherLoginId({ tradeId: " engineering ", joiningDate: "2000-01-05" }).loginId,
      "ENGINEERING05012000@LMIT",
    );
    assert.equal(
      resolveTeacherLoginId({ tradeId: "FITTER", joiningDate: "2024-12-31" }).loginId,
      "FITTER31122024@LMIT",
    );
  });

  it("derives the joining year from joiningDate", () => {
    const result = resolveTeacherLoginId({
      tradeId: "ELECTRICAL",
      joiningDate: "2022-07-15",
    });
    assert.equal(result.joiningYear, 2022);
    assert.equal(result.loginId, "ELECTRICAL15072022@LMIT");
  });

  it("rejects a trade without a valid joining date (year alone cannot form DDMMYYYY)", () => {
    assert.throws(
      () => resolveTeacherLoginId({ tradeId: "ELECTRICAL" }),
      /Joining date is required/,
    );
    assert.throws(
      () => resolveTeacherLoginId({ tradeId: "ELECTRICAL", joiningDate: "15-07-2022" }),
      /Joining date is required/,
    );
    assert.throws(
      () => resolveTeacherLoginId({ tradeId: "ELECTRICAL", joiningYear: "2022" }),
      /Joining date is required/,
    );
  });

  it("rejects malformed joining years when supplied", () => {
    for (const joiningYear of ["22", "20222", "abcd", "1899", "2101"]) {
      assert.throws(
        () => resolveTeacherLoginId({ tradeId: "ELECTRICAL", joiningYear, joiningDate: "2022-07-15" }),
        /4-digit year/,
        `joiningYear=${joiningYear}`,
      );
    }
  });

  it("requires trade and joining date when credentials are supplied", () => {
    assert.throws(
      () =>
        resolveTeacherLoginId({
          email: "electrical2022@lmit.edu",
          password: "teacher",
        }),
      /Trade and joining date are required/,
    );
    assert.throws(
      () =>
        resolveTeacherLoginId({
          joiningYear: "2022",
          email: "electrical2022@lmit.edu",
          password: "teacher",
        }),
      /Trade and joining date are required/,
    );
  });

  it("keeps the legacy no-trade flow at a null Login ID", () => {
    assert.deepEqual(resolveTeacherLoginId({}), {
      canonicalTradeId: "",
      joiningYear: null,
      joiningDateCompact: null,
      loginId: null,
    });
    assert.deepEqual(resolveTeacherLoginId(null), {
      canonicalTradeId: "",
      joiningYear: null,
      joiningDateCompact: null,
      loginId: null,
    });
  });
});
