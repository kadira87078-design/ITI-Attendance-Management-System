"use strict";

/**
 * Unit tests for numeric Roll Number validation and roll-range parsing.
 * (Bulk candidate computation is exercised against the emulator in the
 * integration suite; here we pin the pure validation/parsing rules.)
 */

process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  assertNumericRollNumber,
  parseRollRange,
  rollInRange,
} = require("../src/handlers");

describe("assertNumericRollNumber", () => {
  it("accepts digit-only rolls including leading zeros", () => {
    for (const ok of ["1", "25", "100", "001", "0007"]) {
      assert.doesNotThrow(() => assertNumericRollNumber(ok), ok);
    }
  });

  it("rejects alphabetic, mixed and special-character rolls", () => {
    for (const bad of ["A101", "12A", "1-100", "12@", "", "  ", "1.5", "-3", "+7"]) {
      assert.throws(() => assertNumericRollNumber(bad), /digits only/, bad);
    }
  });
});

describe("parseRollRange + rollInRange", () => {
  it("parses an inclusive range and preserves leading zeros as strings", () => {
    const r = parseRollRange({ startRoll: "001", endRoll: "100" });
    assert.equal(r.startRoll, "001");
    assert.equal(r.endRoll, "100");
    assert.equal(rollInRange("1", r.start, r.end), true);
    assert.equal(rollInRange("001", r.start, r.end), true);
    assert.equal(rollInRange("100", r.start, r.end), true);
    assert.equal(rollInRange("101", r.start, r.end), false);
    assert.equal(rollInRange("0", r.start, r.end), false);
  });

  it("rejects inverted ranges and non-numeric bounds", () => {
    assert.throws(() => parseRollRange({ startRoll: "100", endRoll: "1" }), /less than or equal/);
    assert.throws(() => parseRollRange({ startRoll: "A1", endRoll: "9" }), /digits only/);
    assert.throws(() => parseRollRange({ startRoll: "1", endRoll: "9-9" }), /digits only/);
  });

  it("handles very long numeric rolls via BigInt", () => {
    const r = parseRollRange({ startRoll: "999999999999999999999", endRoll: "999999999999999999999" });
    assert.equal(rollInRange("999999999999999999999", r.start, r.end), true);
    assert.equal(rollInRange("999999999999999999998", r.start, r.end), false);
  });

  it("non-numeric legacy rolls are never in range", () => {
    const r = parseRollRange({ startRoll: "1", endRoll: "100" });
    assert.equal(rollInRange("TEST01", r.start, r.end), false);
    assert.equal(rollInRange("", r.start, r.end), false);
  });
});
