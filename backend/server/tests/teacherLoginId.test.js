"use strict";

/**
 * Unit tests for the teacher Login ID format TRADE@JOINING_YEAR.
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
  it("builds TRADE@JOINING_YEAR from trade and joining year", () => {
    assert.deepEqual(
      resolveTeacherLoginId({ tradeId: "ELECTRICAL", joiningYear: "2022" }),
      { canonicalTradeId: "ELECTRICAL", joiningYear: 2022, loginId: "ELECTRICAL@2022" },
    );
    assert.equal(
      resolveTeacherLoginId({ tradeId: " engineering ", joiningYear: 2000 }).loginId,
      "ENGINEERING@2000",
    );
    assert.equal(
      resolveTeacherLoginId({ tradeId: "FITTER", joiningYear: "2024" }).loginId,
      "FITTER@2024",
    );
  });

  it("derives the joining year from joiningDate when no year is given", () => {
    const result = resolveTeacherLoginId({
      tradeId: "ELECTRICAL",
      joiningDate: "2022-07-15",
    });
    assert.equal(result.joiningYear, 2022);
    assert.equal(result.loginId, "ELECTRICAL@2022");
  });

  it("prefers the explicit joining year over joiningDate", () => {
    const result = resolveTeacherLoginId({
      tradeId: "ELECTRICAL",
      joiningYear: "2020",
      joiningDate: "2022-07-15",
    });
    assert.equal(result.loginId, "ELECTRICAL@2020");
  });

  it("rejects a trade without a joining year", () => {
    assert.throws(
      () => resolveTeacherLoginId({ tradeId: "ELECTRICAL" }),
      /Joining year is required/,
    );
    assert.throws(
      () => resolveTeacherLoginId({ tradeId: "ELECTRICAL", joiningDate: "15-07-2022" }),
      /Joining year is required/,
    );
  });

  it("rejects malformed joining years", () => {
    for (const joiningYear of ["22", "20222", "abcd", "1899", "2101"]) {
      assert.throws(
        () => resolveTeacherLoginId({ tradeId: "ELECTRICAL", joiningYear }),
        /4-digit year/,
        `joiningYear=${joiningYear}`,
      );
    }
  });

  it("requires trade and year when credentials are supplied", () => {
    assert.throws(
      () =>
        resolveTeacherLoginId({
          email: "electrical2022@lmit.edu",
          password: "teacher",
        }),
      /Trade and joining year are required/,
    );
    assert.throws(
      () =>
        resolveTeacherLoginId({
          joiningYear: "2022",
          email: "electrical2022@lmit.edu",
          password: "teacher",
        }),
      /Trade and joining year are required/,
    );
  });

  it("keeps the legacy no-trade flow at a null Login ID", () => {
    assert.deepEqual(resolveTeacherLoginId({}), {
      canonicalTradeId: "",
      joiningYear: null,
      loginId: null,
    });
    assert.deepEqual(resolveTeacherLoginId(null), {
      canonicalTradeId: "",
      joiningYear: null,
      loginId: null,
    });
  });
});
