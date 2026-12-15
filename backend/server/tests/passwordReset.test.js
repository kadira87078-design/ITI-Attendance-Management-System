"use strict";

/**
 * Unit tests for the password-reset target restriction: adminResetPassword
 * must refuse TEACHER and STUDENT targets while still allowing ADMIN and
 * PRINCIPAL account resets. The helper is pure; no Firestore/Auth calls.
 */

// Keep the Admin SDK in emulator mode so requiring handlers.js never needs
// production credentials (same pattern as credentials.test.js).
process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { assertAdminPasswordResetAllowed } = require("../src/handlers");

describe("assertAdminPasswordResetAllowed", () => {
  it("rejects TEACHER targets", () => {
    assert.throws(
      () => assertAdminPasswordResetAllowed("TEACHER"),
      /not available for teacher or student/,
    );
  });

  it("rejects STUDENT targets", () => {
    assert.throws(
      () => assertAdminPasswordResetAllowed("STUDENT"),
      /not available for teacher or student/,
    );
  });

  it("allows ADMIN and PRINCIPAL targets", () => {
    assert.doesNotThrow(() => assertAdminPasswordResetAllowed("ADMIN"));
    assert.doesNotThrow(() => assertAdminPasswordResetAllowed("PRINCIPAL"));
  });

  it("does not block legacy records without a role field via this check", () => {
    assert.doesNotThrow(() => assertAdminPasswordResetAllowed(undefined));
    assert.doesNotThrow(() => assertAdminPasswordResetAllowed(null));
  });
});
