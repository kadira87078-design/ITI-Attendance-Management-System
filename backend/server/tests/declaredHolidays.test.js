"use strict";

/**
 * Phase 3 declared-holidays backend:
 * - pure validation (date/title/scope/tradeIds normalization)
 * - deterministic document ID (the date itself)
 * - handlers registered in the runtime dispatch table
 */

process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const handlersModule = require("../src/handlers");
const { validateHolidayInput, holidayDocId } = handlersModule;

describe("validateHolidayInput", () => {
  it("normalizes a college holiday", () => {
    const holiday = validateHolidayInput({ date: "2026-08-15", title: "Independence Day" });
    assert.equal(holiday.date, "2026-08-15");
    assert.equal(holiday.title, "Independence Day");
    assert.equal(holiday.name, "Independence Day");
    assert.equal(holiday.scope, "COLLEGE");
    assert.deepEqual(holiday.tradeIds, []);
  });

  it("accepts name as title alias and upper-cases trade ids for TRADE scope", () => {
    const holiday = validateHolidayInput({
      date: "2026-09-01",
      name: "Trade Holiday",
      scope: "trade",
      tradeIds: ["elec", "ELEC", " fit "],
    });
    assert.equal(holiday.title, "Trade Holiday");
    assert.equal(holiday.scope, "TRADE");
    assert.deepEqual(holiday.tradeIds, ["ELEC", "FIT"]);
  });

  it("drops tradeIds for COLLEGE scope", () => {
    const holiday = validateHolidayInput({
      date: "2026-09-02",
      title: "College Holiday",
      scope: "COLLEGE",
      tradeIds: ["ELEC"],
    });
    assert.deepEqual(holiday.tradeIds, []);
  });

  it("rejects invalid dates and missing titles", () => {
    assert.throws(() => validateHolidayInput({ date: "15-08-2026", title: "X" }), /valid holiday date/);
    assert.throws(() => validateHolidayInput({ date: "2026-02-30", title: "X" }), /valid holiday date/);
    assert.throws(() => validateHolidayInput({ date: "2026-08-15" }), /title is required/);
    assert.throws(() => validateHolidayInput(null), /valid holiday date/);
  });

  it("rejects non-array tradeIds", () => {
    assert.throws(
      () => validateHolidayInput({ date: "2026-08-15", title: "X", tradeIds: "ELEC" }),
      /tradeIds must be an array/,
    );
  });
});

describe("holidayDocId", () => {
  it("uses the trimmed date as the deterministic document ID", () => {
    assert.equal(holidayDocId("2026-08-15"), "2026-08-15");
    assert.equal(holidayDocId(" 2026-08-15 "), "2026-08-15");
  });
});

describe("declared holiday handler registration", () => {
  it("registers list/create/update/delete in the dispatch table", () => {
    const table = handlersModule.handlers || {};
    for (const name of ["listHolidays", "createHoliday", "updateHoliday", "deleteHoliday"]) {
      assert.equal(typeof table[name], "function", `${name} must be registered`);
    }
  });
});
