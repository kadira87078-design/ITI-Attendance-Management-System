"use strict";

/**
 * Unit tests for the production server's student credential resolution.
 *
 * Direct creation must use the Principal-entered email/password (so the
 * confirmation dialog hands out working credentials); bulk import keeps the
 * generated email + temporary password. No Firestore/Auth calls are made.
 */

// Keep the Admin SDK in emulator mode so requiring handlers.js never needs
// production credentials. The tested helper is pure.
process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  resolveStudentCredentials,
  studentUsesProvidedCredentials,
  deriveStudentUsername,
} = require("../src/handlers");

describe("resolveStudentCredentials", () => {
  it("uses the manually entered email and password for direct creation", () => {
    const result = resolveStudentCredentials({
      email: "  Student@ITI.edu ",
      password: "Sup3rSecret!",
      confirmPassword: "Sup3rSecret!",
      normalizedRollNumber: "S1234",
      useProvidedCredentials: true,
    });

    assert.equal(result.normalizedEmail, "student@iti.edu");
    assert.equal(result.passwordForAuth, "Sup3rSecret!");
    assert.equal(result.credentialNotice, null);
  });

  it("rejects a missing or invalid email for direct creation", () => {
    assert.throws(
      () =>
        resolveStudentCredentials({
          email: "not-an-email",
          password: "Sup3rSecret!",
          confirmPassword: "Sup3rSecret!",
          normalizedRollNumber: "S1234",
          useProvidedCredentials: true,
        }),
      /valid email address is required/,
    );
    assert.throws(
      () =>
        resolveStudentCredentials({
          password: "Sup3rSecret!",
          confirmPassword: "Sup3rSecret!",
          normalizedRollNumber: "S1234",
          useProvidedCredentials: true,
        }),
      /valid email address is required/,
    );
  });

  it("defaults to the singular initial password when none is supplied, rejects bad supplied passwords", () => {
    const defaulted = resolveStudentCredentials({
      email: "Manual.Student@Example.edu",
      normalizedRollNumber: "S1234",
      useProvidedCredentials: true,
    });
    assert.equal(defaulted.normalizedEmail, "manual.student@example.edu");
    assert.equal(defaulted.passwordForAuth, "student");
    assert.throws(
      () =>
        resolveStudentCredentials({
          email: "student@iti.edu",
          password: "short",
          confirmPassword: "short",
          normalizedRollNumber: "S1234",
          useProvidedCredentials: true,
        }),
      /at least 6 characters/,
    );
    assert.throws(
      () =>
        resolveStudentCredentials({
          email: "student@iti.edu",
          password: "Sup3rSecret!",
          confirmPassword: "Different!",
          normalizedRollNumber: "S1234",
          useProvidedCredentials: true,
        }),
      /must match/,
    );
  });

  it("requires a manually entered email for bulk import (never generates one)", () => {
    assert.throws(
      () =>
        resolveStudentCredentials({
          normalizedRollNumber: "S1234",
          useProvidedCredentials: false,
        }),
      /valid email address is required/,
    );
    const result = resolveStudentCredentials({
      email: "Bulk.Student@Example.edu",
      normalizedRollNumber: "S 1234/5",
      useProvidedCredentials: false,
    });
    // Manual email is used verbatim (normalized), never a generated form.
    assert.equal(result.normalizedEmail, "bulk.student@example.edu");
    // Fixed policy password (not a random undisclosed temp password), so
    // bulk-imported students can sign in with Login ID + "student".
    assert.equal(result.passwordForAuth, "student");
    assert.match(result.credentialNotice, /initial|policy/i);
  });
});

describe("deriveStudentUsername", () => {
  const USERNAME_RE = /^[a-z0-9._-]{3,32}$/;

  it("keeps normal rolls unchanged", () => {
    assert.equal(deriveStudentUsername("S9601"), "s9601");
    assert.equal(deriveStudentUsername("001"), "001");
  });

  it("pads very short rolls so they pass username validation", () => {
    assert.equal(deriveStudentUsername("1"), "student-1");
    assert.equal(deriveStudentUsername("AB"), "student-ab");
    assert.ok(USERNAME_RE.test(deriveStudentUsername("1")));
  });

  it("hash-truncates very long rolls to 32 chars deterministically", () => {
    const longRoll = "R".repeat(40);
    const derived = deriveStudentUsername(longRoll);
    assert.equal(derived.length, 32);
    assert.ok(USERNAME_RE.test(derived));
    assert.equal(derived, deriveStudentUsername(longRoll));
    assert.notEqual(derived, deriveStudentUsername("R".repeat(39) + "X"));
  });

  it("sanitizes roll characters like the provisioner did", () => {
    assert.equal(deriveStudentUsername("S 1234/5"), "s-1234-5");
  });
});

describe("studentUsesProvidedCredentials", () => {
  it("uses provided credentials when the current form sends them", () => {
    assert.equal(
      studentUsesProvidedCredentials({
        email: "student@iti.edu",
        password: "Sup3rSecret!",
        confirmPassword: "Sup3rSecret!",
      }),
      true,
    );
  });

  it("falls back for the previously deployed form (no credential fields)", () => {
    assert.equal(
      studentUsesProvidedCredentials({
        name: "Legacy Student",
        tradeId: "TRADE1",
        batchId: "BATCH1",
        rollNumber: "S1234",
        username: "legacy",
        status: "ACTIVE",
      }),
      false,
    );
  });

  it("tolerates empty input", () => {
    assert.equal(studentUsesProvidedCredentials(null), false);
    assert.equal(studentUsesProvidedCredentials(undefined), false);
    assert.equal(studentUsesProvidedCredentials({}), false);
  });
});
