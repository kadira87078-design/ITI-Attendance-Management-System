"use strict";

/**
 * Unit tests for the backend `verifyLoginId` callable (Phase 12B Task 2).
 *
 * verifyLoginId resolves a Login ID to its account (uid, role, email) via
 * login_id_registry + the active profile. It is intentionally
 * unauthenticated (pre-login resolution, same as resolveUsername). It
 * never verifies passwords (stage 2 of the Login ID login flow is the
 * client-side Firebase Auth email/password sign-in).
 *
 * Uses a minimal in-memory Firestore doc shim; no emulator or production
 * project is contacted.
 */

// Keep the Admin SDK in emulator mode so requiring handlers.js never needs
// production credentials.
process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { handlers } = require("../src/handlers");
const { adminDb } = require("../src/admin");

// Minimal doc-store shim: collection(name).doc(id).get()
function installStore(docs) {
  const orig = adminDb.collection;
  adminDb.collection = (name) => ({
    doc: (id) => ({
      async get() {
        const d = docs[name] ? docs[name][id] : undefined;
        return { id, exists: d !== undefined, data: () => d };
      },
    }),
  });
  return () => {
    adminDb.collection = orig;
  };
}

const seed = () => ({
  "login_id_registry": {
    "9601ELEC@LMIT": { role: "STUDENT", accountUid: "student-1", createdAt: "2026-01-01T00:00:00Z" },
    "ELECTRICAL15062026@LMIT": { role: "TEACHER", accountUid: "teacher-1", createdAt: "2026-01-01T00:00:00Z" },
    "PRINCIPAL001@LMIT": { role: "PRINCIPAL", accountUid: "principal-1", createdAt: "2026-01-01T00:00:00Z" },
    "ADMIN001@LMIT": { role: "ADMIN", accountUid: "admin-1", createdAt: "2026-01-01T00:00:00Z" },
    "INACT1@LMIT": { role: "STUDENT", accountUid: "inactive-1", createdAt: "2026-01-01T00:00:00Z" },
    "GHOST@LMIT": { role: "STUDENT", accountUid: "ghost-1", createdAt: "2026-01-01T00:00:00Z" },
    // Conflicting mapping: exact and upper-case forms point at different accounts.
    "DUAL1@LMIT": { role: "STUDENT", accountUid: "student-1", createdAt: "2026-01-01T00:00:00Z" },
    "dual1@lmit": { role: "STUDENT", accountUid: "student-2", createdAt: "2026-01-01T00:00:00Z" },
    // Incorrect role/profile mapping: registry says TEACHER, profile is STUDENT.
    "MISMATCH@LMIT": { role: "TEACHER", accountUid: "student-1", createdAt: "2026-01-01T00:00:00Z" },
  },
  Students: {
    "student-1": { uid: "student-1", email: "student1@test.example", isActive: true },
    "student-2": { uid: "student-2", email: "student2@test.example", isActive: true },
    "inactive-1": { uid: "inactive-1", email: "inactive1@test.example", isActive: false },
  },
  Teachers: {
    "teacher-1": { uid: "teacher-1", email: "teacher1@test.example", isActive: true },
  },
  Principals: {
    "principal-1": { uid: "principal-1", email: "principal1@test.example", isActive: true },
  },
  admins: {
    "admin-1": { uid: "admin-1", email: "admin@test.example", isActive: true },
  },
});

let restore;
before(() => {
  restore = installStore(seed());
});
after(() => {
  if (restore) restore();
});

describe("verifyLoginId", () => {
  it("resolves a valid Student Login ID to uid, role, loginId and email", async () => {
    const result = await handlers.verifyLoginId({ data: { loginId: "9601ELEC@LMIT" } });
    assert.deepEqual(result, {
      uid: "student-1",
      role: "STUDENT",
      loginId: "9601ELEC@LMIT",
      email: "student1@test.example",
    });
  });

  it("normalizes a lower-case Student Login ID to the canonical upper-case form", async () => {
    const result = await handlers.verifyLoginId({ data: { loginId: "9601elec@lmit" } });
    assert.equal(result.uid, "student-1");
    assert.equal(result.loginId, "9601ELEC@LMIT");
  });

  it("resolves a valid Teacher Login ID ({Trade}{DDMMYYYY}@LMIT)", async () => {
    const result = await handlers.verifyLoginId({ data: { loginId: "ELECTRICAL15062026@LMIT" } });
    assert.equal(result.uid, "teacher-1");
    assert.equal(result.role, "TEACHER");
    assert.equal(result.email, "teacher1@test.example");
  });

  it("resolves a valid Principal Login ID (PRINCIPAL001@LMIT)", async () => {
    const result = await handlers.verifyLoginId({ data: { loginId: "PRINCIPAL001@LMIT" } });
    assert.equal(result.uid, "principal-1");
    assert.equal(result.role, "PRINCIPAL");
    assert.equal(result.email, "principal1@test.example");
  });

  it("resolves a valid Admin Login ID (ADMIN001@LMIT)", async () => {
    const result = await handlers.verifyLoginId({ data: { loginId: "ADMIN001@LMIT" } });
    assert.equal(result.uid, "admin-1");
    assert.equal(result.role, "ADMIN");
    assert.equal(result.email, "admin@test.example");
  });

  it("rejects an incorrect (unknown) Login ID with not-found", async () => {
    await assert.rejects(
      () => handlers.verifyLoginId({ data: { loginId: "UNKNOWN1@LMIT" } }),
      /Login ID not found/,
    );
  });

  it("rejects a missing loginId with invalid-argument", async () => {
    await assert.rejects(
      () => handlers.verifyLoginId({ data: {} }),
      /loginId is required/,
    );
    await assert.rejects(
      () => handlers.verifyLoginId({ data: { loginId: 42 } }),
      /loginId is required/,
    );
  });

  it("rejects an inactive account with failed-precondition", async () => {
    await assert.rejects(
      () => handlers.verifyLoginId({ data: { loginId: "INACT1@LMIT" } }),
      /not active/,
    );
  });

  it("rejects a registry entry whose account has no profile (conflicting entry)", async () => {
    await assert.rejects(
      () => handlers.verifyLoginId({ data: { loginId: "GHOST@LMIT" } }),
      /No profile found/,
    );
  });

  it("rejects conflicting registry mappings (exact vs upper-case forms disagree)", async () => {
    await assert.rejects(
      () => handlers.verifyLoginId({ data: { loginId: "dual1@lmit" } }),
      /conflicting registry mappings/,
    );
  });

  it("rejects an incorrect registry/profile role mapping", async () => {
    await assert.rejects(
      () => handlers.verifyLoginId({ data: { loginId: "MISMATCH@LMIT" } }),
      /does not match profile role/,
    );
  });

  it("is intentionally unauthenticated (pre-login resolution works without a caller)", async () => {
    // No requireCaller/ctx.require* is provided: the handler must still resolve.
    const result = await handlers.verifyLoginId({ data: { loginId: "9601ELEC@LMIT" } });
    assert.equal(result.uid, "student-1");
  });

  it("never trusts a frontend-supplied role (role comes from the profile)", async () => {
    const result = await handlers.verifyLoginId({
      data: { loginId: "9601ELEC@LMIT", role: "ADMIN" },
    });
    assert.equal(result.role, "STUDENT");
  });
});
