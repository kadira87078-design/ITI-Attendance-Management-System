"use strict";

/**
 * Declared-holidays validation (origin lineage, reconciled Phase 5):
 * - validateHolidayInput: name/title, date, GLOBAL/TRADE scope semantics
 * - holidayDocId(date, name): deterministic `${date}_${SLUG}` IDs
 * - handlers registered in the runtime dispatch table
 */

process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const handlersModule = require("../src/handlers");
const { validateHolidayInput, holidayDocId } = handlersModule;

describe("validateHolidayInput (reconciled origin semantics)", () => {
  it("normalizes a global holiday from title", () => {
    const holiday = validateHolidayInput({ date: "2026-08-15", title: "Independence Day" });
    assert.equal(holiday.date, "2026-08-15");
    assert.equal(holiday.name, "Independence Day");
    assert.equal(holiday.scope, "GLOBAL");
    assert.deepEqual(holiday.tradeIdsRaw, []);
  });

  it("infers TRADE scope from tradeIds (raw ids preserved; trimmed downstream)", () => {
    const holiday = validateHolidayInput({
      date: "2026-09-01",
      name: "Trade Holiday",
      tradeIds: ["elec", " fit "],
    });
    assert.equal(holiday.scope, "TRADE");
    assert.deepEqual(holiday.tradeIdsRaw, ["elec", " fit "]);
  });

  it("rejects invalid scope, dates and missing names", () => {
    assert.throws(
      () => validateHolidayInput({ date: "2026-08-15", name: "X", scope: "OTHER" }),
      /Holiday scope must be GLOBAL or TRADE/,
    );
    assert.throws(() => validateHolidayInput({ date: "15-08-2026", name: "X" }), /valid YYYY-MM-DD/);
    assert.throws(() => validateHolidayInput({ date: "2026-08-15" }), /name is required/);
  });
});

describe("holidayDocId", () => {
  it("builds deterministic date_slug IDs", () => {
    assert.equal(holidayDocId("2026-08-15", "Independence Day"), "2026-08-15_INDEPENDENCE_DAY");
    assert.equal(holidayDocId("2026-08-15", ""), "2026-08-15_HOLIDAY");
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
