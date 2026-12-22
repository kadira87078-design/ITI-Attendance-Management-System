"use strict";

/**
 * Focused tests for the Admin bootstrap initial password (Phase 12B Task 2A).
 *
 * The approved Admin initial password is "admin123" (>= 6 chars, the
 * Firebase Auth minimum). An operator-supplied BOOTSTRAP_ADMIN_PASSWORD
 * keeps the stronger >= 12 rule. No Firebase project is contacted:
 * requiring the script no longer runs main() (guarded by require.main).
 */

process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  ADMIN_INITIAL_PASSWORD,
  resolveBootstrapAdminPassword,
} = require("../scripts/bootstrap-admin.cjs");

describe("admin bootstrap initial password", () => {
  it("defaults to the approved initial password when none is supplied", () => {
    assert.equal(resolveBootstrapAdminPassword({}), "admin123");
    assert.equal(resolveBootstrapAdminPassword({ BOOTSTRAP_ADMIN_PASSWORD: "" }), "admin123");
    assert.equal(resolveBootstrapAdminPassword(null), "admin123");
    assert.equal(ADMIN_INITIAL_PASSWORD, "admin123");
  });

  it("satisfies the Firebase Auth minimum password length of 6", () => {
    assert.ok(ADMIN_INITIAL_PASSWORD.length >= 6);
  });

  it("respects a strong operator-supplied password (>= 12 chars)", () => {
    assert.equal(
      resolveBootstrapAdminPassword({ BOOTSTRAP_ADMIN_PASSWORD: "Sup3rSecret123!" }),
      "Sup3rSecret123!",
    );
  });

  it("rejects a weak operator-supplied password (< 12 chars)", () => {
    assert.throws(
      () => resolveBootstrapAdminPassword({ BOOTSTRAP_ADMIN_PASSWORD: "admin123" }),
      /at least 12 characters/,
    );
    assert.throws(
      () => resolveBootstrapAdminPassword({ BOOTSTRAP_ADMIN_PASSWORD: "short" }),
      /at least 12 characters/,
    );
  });
});
