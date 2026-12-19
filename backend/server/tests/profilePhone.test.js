"use strict";

/**
 * Unit tests for Phase 2 profile/phone hardening:
 *  - phone normalization + self-profile field matrix (pure helpers)
 *  - updateOwnProfile role enforcement, persistence, validation and audit
 *  - cross-role normalized-phone uniqueness (index + legacy raw scan)
 *  - concurrent duplicate-phone reservations (transactional index guard)
 *  - adminResetPassword minimum password length alignment (12 chars)
 *
 * Uses an in-memory Firestore/Auth shim installed only for this file; no
 * emulator or production project is contacted.
 */

process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizePhoneNumber,
  requirePhoneNumber,
  STUDENT_CONTACT_MESSAGE,
  allowedSelfProfileFields,
  assertSelfProfileFieldsAllowed,
  updateOwnProfile,
  adminResetPassword,
  provisionStudent,
} = require("../src/handlers");
const { requireAnyAuthenticated, requireAdmin } = require("../src/authz");
const { adminDb, adminAuth } = require("../src/admin");

const clone = (value) => (value === undefined ? undefined : structuredClone(value));

class FakeStore {
  constructor() {
    this.collections = new Map();
    this._txQueue = Promise.resolve();
    this.seq = 0;
  }

  map(name) {
    if (!this.collections.has(name)) this.collections.set(name, new Map());
    return this.collections.get(name);
  }

  seed(name, id, data) {
    this.map(name).set(id, clone(data));
  }

  read(name, id) {
    const value = this.map(name).get(id);
    return value === undefined ? undefined : clone(value);
  }

  ids(name) {
    return [...this.map(name).keys()];
  }

  makeDocRef(name, id) {
    const store = this;
    return {
      id,
      name,
      async get() {
        const data = store.map(name).get(id);
        return {
          id,
          exists: data !== undefined,
          data: () => (data === undefined ? undefined : clone(data)),
        };
      },
      async update(patch) {
        const existing = store.map(name).get(id);
        if (existing === undefined) throw new Error(`No document to update: ${name}/${id}`);
        store.map(name).set(id, { ...existing, ...clone(patch) });
      },
      async set(data, options) {
        const existing = options && options.merge ? store.map(name).get(id) || {} : {};
        store.map(name).set(id, { ...existing, ...clone(data) });
      },
      async create(data) {
        if (store.map(name).has(id)) throw new Error(`ALREADY_EXISTS: ${name}/${id}`);
        store.map(name).set(id, clone(data));
      },
    };
  }

  makeQuery(name, filters) {
    const store = this;
    const query = {
      _limit: null,
      where(field, op, value) {
        return store.makeQuery(name, [...filters, { field, op, value }]);
      },
      limit(n) {
        query._limit = n;
        return query;
      },
      async get() {
        let entries = [...store.map(name).entries()];
        for (const f of filters) {
          entries = entries.filter(([, data]) => {
            if (f.op === "==") return data && data[f.field] === f.value;
            return false;
          });
        }
        if (query._limit != null) entries = entries.slice(0, query._limit);
        return {
          empty: entries.length === 0,
          size: entries.length,
          docs: entries.map(([id, data]) => ({
            id,
            exists: true,
            data: () => clone(data),
            ref: store.makeDocRef(name, id),
          })),
        };
      },
    };
    return query;
  }

  collection(name) {
    const store = this;
    return {
      doc(id) {
        return store.makeDocRef(name, id);
      },
      where(field, op, value) {
        return store.makeQuery(name, [{ field, op, value }]);
      },
      limit(n) {
        return store.makeQuery(name, []).limit(n);
      },
      async get() {
        return store.makeQuery(name, []).get();
      },
      async add(record) {
        const id = `auto_${++store.seq}`;
        store.map(name).set(id, clone(record));
        return store.makeDocRef(name, id);
      },
    };
  }

  batch() {
    const store = this;
    const ops = [];
    return {
      update(ref, patch) {
        ops.push(() => ref.update(patch));
      },
      create(ref, data) {
        ops.push(() => ref.create(data));
      },
      set(ref, data) {
        ops.push(() => ref.set(data));
      },
      async commit() {
        for (const op of ops) await op();
      },
    };
  }

  // Serializes transactions and exposes the current committed state inside
  // them, mirroring the single-document conflict semantics of the real
  // Firestore transaction used by reservePhoneNumber.
  runTransaction(fn) {
    const run = async () => {
      const tx = {
        get: async (ref) => ref.get(),
        set: (ref, data) => {
          store.map(ref.name).set(ref.id, clone(data));
        },
        update: (ref, patch) => {
          const existing = store.map(ref.name).get(ref.id) || {};
          store.map(ref.name).set(ref.id, { ...existing, ...clone(patch) });
        },
        delete: (ref) => {
          store.map(ref.name).delete(ref.id);
        },
      };
      return fn(tx);
    };
    const result = this._txQueue.then(run, run);
    this._txQueue = result.catch(() => {});
    return result;
  }
}

const original = {};
let store;

const auditEntries = () =>
  store
    .ids("audit_logs")
    .map((id) => store.read("audit_logs", id));

const makeCtx = (user, data) => ({
  data,
  requireAnyAuthenticated: async () => requireAnyAuthenticated(user),
  requireAdmin: async () => requireAdmin(user),
});

before(() => {
  original.collection = adminDb.collection;
  original.runTransaction = adminDb.runTransaction;
  original.batch = adminDb.batch;
  original.updateUser = adminAuth.updateUser;
  original.createUser = adminAuth.createUser;
  original.setCustomUserClaims = adminAuth.setCustomUserClaims;
  original.deleteUser = adminAuth.deleteUser;
  original.authDisplayNames = new Map();

  store = new FakeStore();
  adminDb.collection = (name) => store.collection(name);
  adminDb.runTransaction = (fn) => store.runTransaction(fn);
  adminDb.batch = () => store.batch();
  adminAuth.updateUser = async (uid, patch) => {
    original.authDisplayNames.set(uid, { ...(original.authDisplayNames.get(uid) || {}), ...patch });
    return { uid };
  };
  adminAuth.createUser = async (params) => ({ uid: "provisioned-student-1", email: params.email });
  adminAuth.setCustomUserClaims = async () => {};
  adminAuth.deleteUser = async () => {};
});

after(() => {
  adminDb.collection = original.collection;
  adminDb.runTransaction = original.runTransaction;
  adminDb.batch = original.batch;
  adminAuth.updateUser = original.updateUser;
  adminAuth.createUser = original.createUser;
  adminAuth.setCustomUserClaims = original.setCustomUserClaims;
  adminAuth.deleteUser = original.deleteUser;
});

beforeEach(() => {
  store = new FakeStore();
  original.authDisplayNames.clear();
  store.seed("users", "admin-1", {
    uid: "admin-1",
    name: "Admin One",
    role: "ADMIN",
    status: "ACTIVE",
    phone: "",
    address: "",
  });
  store.seed("users", "principal-1", {
    uid: "principal-1",
    name: "Principal One",
    role: "PRINCIPAL",
    status: "ACTIVE",
    phone: "",
    address: "",
  });
  store.seed("users", "teacher-1", {
    uid: "teacher-1",
    name: "Teacher One",
    role: "TEACHER",
    status: "ACTIVE",
    phone: "",
    address: "",
  });
  store.seed("teachers", "teacher-1", {
    uid: "teacher-1",
    name: "Teacher One",
    role: "TEACHER",
    status: "ACTIVE",
    phone: "",
    address: "",
  });
  store.seed("users", "student-1", {
    uid: "student-1",
    name: "Student One",
    role: "STUDENT",
    status: "ACTIVE",
    phone: "9000000001",
    address: "Hostel",
  });
  store.seed("students", "student-one-1", {
    uid: "student-1",
    name: "Student One",
    role: "STUDENT",
    status: "ACTIVE",
    phone: "9000000001",
    address: "Hostel",
  });
});

describe("normalizePhoneNumber", () => {
  it("accepts common formatting and returns canonical digits", () => {
    assert.equal(normalizePhoneNumber(" +91 98765-43210 "), "919876543210");
    assert.equal(normalizePhoneNumber("(022) 1234.5678"), "02212345678");
    assert.equal(normalizePhoneNumber("9876543210"), "9876543210");
  });

  it("treats blank values as no phone", () => {
    assert.equal(normalizePhoneNumber(""), "");
    assert.equal(normalizePhoneNumber("   "), "");
    assert.equal(normalizePhoneNumber(null), "");
    assert.equal(normalizePhoneNumber(undefined), "");
  });

  it("rejects malformed characters, too few digits and too many digits", () => {
    assert.throws(() => normalizePhoneNumber("12345"), /between 7 and 15 digits/);
    assert.throws(() => normalizePhoneNumber("1234567890123456"), /between 7 and 15 digits/);
    assert.throws(() => normalizePhoneNumber("98765abc10"), /may contain only digits/);
    assert.throws(() => normalizePhoneNumber("+91+9876543210"), /may contain only digits/);
    assert.throws(() => normalizePhoneNumber(9876543210), /must be a string/);
  });
});

describe("requirePhoneNumber (new registrations)", () => {
  it("returns the normalized phone for valid input", () => {
    assert.equal(requirePhoneNumber("+91 98765-43210"), "919876543210");
    assert.equal(requirePhoneNumber("9876543210"), "9876543210");
  });

  it("rejects missing/blank phones for new registrations", () => {
    for (const value of ["", "   ", null, undefined]) {
      assert.throws(
        () => requirePhoneNumber(value),
        (err) => err.code === "invalid-argument" && /Phone number is required/.test(err.message),
      );
    }
  });

  it("rejects malformed numbers via the canonical policy", () => {
    assert.throws(() => requirePhoneNumber("12345"), /between 7 and 15 digits/);
    assert.throws(() => requirePhoneNumber("98765abc10"), /may contain only digits/);
  });
});

describe("self-profile field matrix", () => {
  it("exposes the documented editable fields per role", () => {
    assert.deepEqual(allowedSelfProfileFields("ADMIN"), ["name", "phone", "address"]);
    assert.deepEqual(allowedSelfProfileFields("PRINCIPAL"), ["name", "phone", "address"]);
    assert.deepEqual(allowedSelfProfileFields("TEACHER"), ["phone", "address"]);
    assert.deepEqual(allowedSelfProfileFields("STUDENT"), []);
    assert.deepEqual(allowedSelfProfileFields("UNKNOWN"), []);
  });

  it("denies disallowed fields with permission-denied errors", () => {
    assert.throws(
      () => assertSelfProfileFieldsAllowed("TEACHER", { name: "Renamed" }),
      (err) => err.code === "permission-denied" && /not allowed to edit "name"/.test(err.message),
    );
    assert.throws(
      () => assertSelfProfileFieldsAllowed("STUDENT", { phone: "9876543210" }),
      (err) =>
        err.code === "permission-denied" &&
        err.message ===
          "Your contact details cannot be edited directly. Please contact your administrator for assistance.",
    );
    // Every student contact/profile key is rejected, including DOB and
    // guardian phone (Issue 6).
    for (const key of ["address", "dateOfBirth", "parentGuardianPhone", "name"]) {
      assert.throws(
        () => assertSelfProfileFieldsAllowed("STUDENT", { [key]: "x" }),
        (err) => err.code === "permission-denied" && err.message === STUDENT_CONTACT_MESSAGE,
      );
    }
    assert.throws(
      () => assertSelfProfileFieldsAllowed("ADMIN", { role: "PRINCIPAL" }),
      (err) => err.code === "permission-denied" && /"role"/.test(err.message),
    );
    assert.doesNotThrow(() =>
      assertSelfProfileFieldsAllowed("PRINCIPAL", { name: "P", phone: "9876543210", address: "A" }),
    );
  });
});

describe("updateOwnProfile", () => {
  it("ADMIN can persist display name, normalized phone and home address (Fix A/C/E)", async () => {
    const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    const result = await updateOwnProfile(
      makeCtx(admin, { name: "  Admin Renamed ", phone: "+91 98765-43210", address: " 12 MG Road " }),
    );

    assert.equal(result.name, "Admin Renamed");
    assert.equal(result.phone, "919876543210");
    assert.equal(result.address, "12 MG Road");

    const saved = store.read("users", "admin-1");
    assert.equal(saved.name, "Admin Renamed");
    assert.equal(saved.phone, "919876543210");
    assert.equal(saved.phoneNormalized, "919876543210");
    assert.equal(saved.address, "12 MG Road");
    assert.equal(original.authDisplayNames.get("admin-1").displayName, "Admin Renamed");
    assert.equal(store.read("phone_index", "919876543210").uid, "admin-1");

    const audits = auditEntries();
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, "USER_UPDATED");
    assert.deepEqual(audits[0].details.updatedFields, ["name", "phone", "address"]);
  });

  it("PRINCIPAL can persist display name and home address (Fix A)", async () => {
    const principal = { uid: "principal-1", role: "PRINCIPAL", status: "ACTIVE" };
    await updateOwnProfile(
      makeCtx(principal, { name: "Principal Renamed", address: "Principal Home" }),
    );
    const saved = store.read("users", "principal-1");
    assert.equal(saved.name, "Principal Renamed");
    assert.equal(saved.address, "Principal Home");
  });

  it("ADMIN/PRINCIPAL address-only saves persist without touching phone (Issue 1)", async () => {
    for (const [uid, role] of [
      ["admin-1", "ADMIN"],
      ["principal-1", "PRINCIPAL"],
    ]) {
      const before = store.read("users", uid);
      await updateOwnProfile(makeCtx({ uid, role, status: "ACTIVE" }, { address: "  New Home Address  " }));
      const saved = store.read("users", uid);
      assert.equal(saved.address, "New Home Address");
      assert.equal(saved.phone, before.phone || "");
    }
  });

  it("TEACHER can edit phone/address but display-name edits are rejected server-side (Fix E)", async () => {
    const teacher = { uid: "teacher-1", role: "TEACHER", status: "ACTIVE" };
    await assert.rejects(
      updateOwnProfile(makeCtx(teacher, { name: "Renamed Teacher" })),
      (err) => err.code === "permission-denied",
    );
    assert.equal(store.read("users", "teacher-1").name, "Teacher One");

    await updateOwnProfile(
      makeCtx(teacher, { phone: "98765 43210", address: "Teacher Home" }),
    );
    const user = store.read("users", "teacher-1");
    const roleDoc = store.read("teachers", "teacher-1");
    assert.equal(user.phone, "9876543210");
    assert.equal(user.phoneNormalized, "9876543210");
    assert.equal(user.address, "Teacher Home");
    assert.equal(roleDoc.phone, "9876543210");
    assert.equal(roleDoc.phoneNormalized, "9876543210");
    assert.equal(roleDoc.address, "Teacher Home");
    assert.equal(roleDoc.name, "Teacher One");
  });

  it("STUDENT cannot edit any profile or contact detail (Fix F)", async () => {
    const student = { uid: "student-1", role: "STUDENT", status: "ACTIVE" };
    for (const payload of [
      { name: "Hacked" },
      { phone: "9999999999" },
      { address: "Elsewhere" },
      { phone: "9999999999", address: "Elsewhere" },
    ]) {
      await assert.rejects(
        updateOwnProfile(makeCtx(student, payload)),
        (err) => err.code === "permission-denied" && err.message === STUDENT_CONTACT_MESSAGE,
      );
    }
    const saved = store.read("students", "student-one-1");
    assert.equal(saved.phone, "9000000001");
    assert.equal(saved.address, "Hostel");
    assert.equal(saved.name, "Student One");
  });

  it("rejects invalid payloads and field values", async () => {
    const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    await assert.rejects(updateOwnProfile(makeCtx(admin, { name: "   " })), /non-empty string/);
    await assert.rejects(
      updateOwnProfile(makeCtx(admin, { phone: "12345" })),
      /between 7 and 15 digits/,
    );
    await assert.rejects(
      updateOwnProfile(makeCtx(admin, { address: 12345 })),
      /Address must be a string/,
    );
    await assert.rejects(
      updateOwnProfile({ ...makeCtx(admin, {}), data: ["bad"] }),
      /must be an object/,
    );
    assert.equal(store.read("users", "admin-1").address, "");
  });

  it("rejects a phone matching another account's legacy raw (formatted) phone across roles", async () => {
    // Legacy record has only the raw formatted phone, no normalized field.
    store.seed("users", "legacy-1", {
      uid: "legacy-1",
      name: "Legacy User",
      role: "ADMIN",
      status: "ACTIVE",
      phone: "+91 98765-43210",
    });
    const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    await assert.rejects(
      updateOwnProfile(makeCtx(admin, { phone: "919876543210" })),
      (err) => err.code === "already-exists" && /already registered/.test(err.message),
    );
    assert.equal(store.read("users", "admin-1").phone, "");
    assert.equal(store.read("phone_index", "919876543210"), undefined);
  });

  it("rejects a phone already reserved in phone_index by another uid (transaction guard)", async () => {
    store.seed("phone_index", "9876543210", {
      phoneNormalized: "9876543210",
      uid: "someone-else",
    });
    const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    await assert.rejects(
      updateOwnProfile(makeCtx(admin, { phone: "9876543210" })),
      (err) => err.code === "already-exists",
    );
    assert.equal(store.read("phone_index", "9876543210").uid, "someone-else");
  });

  it("allows the same owner to re-save their own number and releases it when cleared", async () => {
    const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    await updateOwnProfile(makeCtx(admin, { phone: "9876543210" }));
    await updateOwnProfile(makeCtx(admin, { phone: "98765 43210" }));
    assert.equal(store.read("phone_index", "9876543210").uid, "admin-1");

    await updateOwnProfile(makeCtx(admin, { phone: "" }));
    assert.equal(store.read("users", "admin-1").phone, "");
    assert.equal(store.read("phone_index", "9876543210"), undefined);

    const principal = { uid: "principal-1", role: "PRINCIPAL", status: "ACTIVE" };
    await updateOwnProfile(makeCtx(principal, { phone: "9876543210" }));
    assert.equal(store.read("phone_index", "9876543210").uid, "principal-1");
  });

  it("concurrent requests for the same phone: exactly one succeeds", async () => {
    const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    const principal = { uid: "principal-1", role: "PRINCIPAL", status: "ACTIVE" };
    const results = await Promise.allSettled([
      updateOwnProfile(makeCtx(admin, { phone: "+91 99999-88888" })),
      updateOwnProfile(makeCtx(principal, { phone: "919999988888" })),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, "already-exists");

    const owner = store.read("phone_index", "919999988888").uid;
    const winnerUid = results[0].status === "fulfilled" ? "admin-1" : "principal-1";
    const loserUid = winnerUid === "admin-1" ? "principal-1" : "admin-1";
    assert.equal(owner, winnerUid);
    assert.equal(store.read("users", winnerUid).phone, "919999988888");
    assert.equal(store.read("users", loserUid).phone, "");
  });
});

describe("adminResetPassword validation", () => {
  it("requires at least 12 characters (aligned with Principal creation/Get Credential)", async () => {
    const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    await assert.rejects(
      adminResetPassword(makeCtx(admin, { targetUid: "principal-1", newPassword: "short123" })),
      /at least 12 characters/,
    );
    await assert.rejects(
      adminResetPassword(makeCtx(admin, { targetUid: "principal-1", newPassword: "12345678" })),
      /at least 12 characters/,
    );
  });
});

describe("provisionStudent trade canonicalization (Phase 2.2 B2)", () => {
  it("stores the canonical trade document ID for lowercase/mixed-case input", async () => {
    store.seed("trades", "RACS", { code: "RACS", name: "Refrigeration", status: "ACTIVE" });
    const caller = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    const result = await provisionStudent(
      caller,
      {
        name: "Case Test Student",
        rollNumber: "7001",
        tradeId: "racs",
        phone: "9812345670",
      },
      { checkTradeBatchExists: true, requirePhone: true, useProvidedCredentials: false },
    );
    assert.equal(result.tradeId, "RACS");
    const saved = store.read("students", result.studentDocId);
    assert.equal(saved.tradeId, "RACS");
    assert.equal(saved.loginId, "7001RACS@LMIT");
  });

  it("still requires a valid phone for new registrations (B3 companion)", async () => {
    store.seed("trades", "RACS", { code: "RACS", name: "Refrigeration", status: "ACTIVE" });
    const caller = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    await assert.rejects(
      provisionStudent(
        caller,
        { name: "No Phone Student", rollNumber: "7002", tradeId: "RACS" },
        { checkTradeBatchExists: true, requirePhone: true, useProvidedCredentials: false },
      ),
      (err) => err.code === "invalid-argument" && /Phone number is required/.test(err.message),
    );
  });
});
