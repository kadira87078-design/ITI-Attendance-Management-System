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
  assignRole,
  normalizePhoneNumber,
  requirePhoneNumber,
  STUDENT_CONTACT_MESSAGE,
  allowedSelfProfileFields,
  assertSelfProfileFieldsAllowed,
  updateOwnProfile,
  adminResetPassword,
  provisionStudent,
  provisionTeacher,
  provisionPrincipal,
  resolveUsername,
  updateStudent,
  updateTeacher,
  updatePrincipal,
  permanentDeletePrincipal,
  planPrincipalPermanentDeletion,
  getStudent,
  exportTradeCredentials,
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
    const ref = {
      id,
      name,
      async get() {
        const data = store.map(name).get(id);
        return {
          id,
          exists: data !== undefined,
          data: () => (data === undefined ? undefined : clone(data)),
          ref,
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
    ref.ref = ref;
    return ref;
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
      count() {
        return {
          async get() {
            let entries = [...store.map(name).values()];
            for (const f of filters) {
              if (f.op === "==") entries = entries.filter((data) => data && data[f.field] === f.value);
            }
            return { data: () => ({ count: entries.length }) };
          },
        };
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
      delete(ref) {
        ops.push(() => {
          store.map(ref.name).delete(ref.id);
        });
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
const claimsCalls = [];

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
  original.getUser = adminAuth.getUser;
  original.deleteUser = adminAuth.deleteUser;
  original.getUserByEmail = adminAuth.getUserByEmail;
  original.authDisplayNames = new Map();

  store = new FakeStore();
  adminDb.collection = (name) => store.collection(name);
  adminDb.runTransaction = (fn) => store.runTransaction(fn);
  adminDb.batch = () => store.batch();
  adminAuth.updateUser = async (uid, patch) => {
    original.authDisplayNames.set(uid, { ...(original.authDisplayNames.get(uid) || {}), ...patch });
    return { uid };
  };
  original.createdUserParams = [];
  adminAuth.createUser = async (params) => {
    original.createdUserParams.push(params);
    return { uid: "provisioned-student-1", email: params.email };
  };
  adminAuth.getUser = async (uid) => {
    const doc = store.read("users", uid);
    if (!doc) {
      const err = new Error("No user record");
      err.code = "auth/user-not-found";
      throw err;
    }
    return {
      uid,
      email: doc.email || `${uid}@example.edu`,
      customClaims: { role: doc.role },
    };
  };
  adminAuth.setCustomUserClaims = async (uid, claims) => {
    claimsCalls.push({ uid, claims });
  };
  adminAuth.deleteUser = async () => {};
  adminAuth.getUserByEmail = async () => {
    const err = new Error("There is no user record corresponding to this identifier.");
    err.code = "auth/user-not-found";
    throw err;
  };
});

after(() => {
  adminDb.collection = original.collection;
  adminDb.runTransaction = original.runTransaction;
  adminDb.batch = original.batch;
  adminAuth.updateUser = original.updateUser;
  adminAuth.createUser = original.createUser;
  adminAuth.setCustomUserClaims = original.setCustomUserClaims;
  adminAuth.getUser = original.getUser;
  adminAuth.deleteUser = original.deleteUser;
  adminAuth.getUserByEmail = original.getUserByEmail;
});

beforeEach(() => {
  store = new FakeStore();
  original.authDisplayNames.clear();
  claimsCalls.length = 0;
  if (original.createdUserParams) original.createdUserParams.length = 0;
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
    assert.deepEqual(allowedSelfProfileFields("ADMIN"), ["name", "phone", "address", "email"]);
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
        email: "case.student@example.edu",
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

describe("Phase 7 email generation + ADMIN email management", () => {
  it("provisionStudent uses the manually entered email in Auth + Firestore (never generated)", async () => {
    store.seed("trades", "RACS", { code: "RACS", name: "Refrigeration", status: "ACTIVE" });
    const caller = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    const result = await provisionStudent(
      caller,
      {
        name: "Manual Email Student",
        rollNumber: "7003",
        tradeId: "RACS",
        phone: "9812345673",
        email: "Manual.Student@Example.edu",
      },
      { checkTradeBatchExists: true, requirePhone: true, useProvidedCredentials: false },
    );
    const created = original.createdUserParams.at(-1);
    assert.equal(created.email, "manual.student@example.edu");
    assert.equal(created.password, "student");
    assert.equal(store.read("students", result.studentDocId).email, "manual.student@example.edu");
  });

  it("provisionStudent rejects a missing/invalid manual email before creating Auth user", async () => {
    store.seed("trades", "RACS", { code: "RACS", name: "Refrigeration", status: "ACTIVE" });
    const caller = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    await assert.rejects(
      provisionStudent(
        caller,
        { name: "No Email Student", rollNumber: "7004", tradeId: "RACS", phone: "9812345674" },
        { checkTradeBatchExists: true, requirePhone: true, useProvidedCredentials: false },
      ),
      (err) => err.code === "invalid-argument" && /valid email address is required/.test(err.message),
    );
    assert.equal(original.createdUserParams.length, 0);
  });

  it("provisionTeacher uses the manually entered email in Auth + Firestore", async () => {
    store.seed("trades", "ELEC", { code: "ELEC", name: "Electrician", status: "ACTIVE" });
    const caller = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    await provisionTeacher(
      caller,
      {
        name: "Manual Email Teacher",
        tradeId: "elec",
        joiningDate: "2020-01-15",
        email: "Manual.Teacher@Example.edu",
        phone: "9812345675",
      },
      { requirePhone: true },
    );
    const created = original.createdUserParams.at(-1);
    assert.equal(created.email, "manual.teacher@example.edu");
    assert.equal(created.password, "teacher");
    assert.equal(store.read("teachers", "provisioned-student-1").email, "manual.teacher@example.edu");
  });

  it("provisionPrincipal requires a manual email and stores it normalized", async () => {
    const caller = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    await assert.rejects(
      provisionPrincipal(caller, { name: "No Email Principal", password: "Sup3rSecret123!", phone: "9812345676" }),
      (err) => err.code === "invalid-argument",
    );
    await provisionPrincipal(caller, {
      name: "Manual Principal",
      email: "Manual.Principal@Example.edu",
      password: "Sup3rSecret123!",
      confirmPassword: "Sup3rSecret123!",
      phone: "9812345676",
    });
    const created = original.createdUserParams.at(-1);
    assert.equal(created.email, "manual.principal@example.edu");
    const doc = store.read("principals", "provisioned-student-1");
    assert.equal(doc.email, "manual.principal@example.edu");
    assert.equal(doc.phoneNormalized, "9812345676");
  });

  it("ADMIN email change syncs Auth + Firestore for a student", async () => {
    const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    const result = await updateStudent(
      makeCtx(admin, { studentUid: "student-1", email: "Phase7.Student@LMTI.edu" }),
    );
    assert.equal(result.email, "phase7.student@lmti.edu");
    assert.equal(store.read("students", "student-one-1").email, "phase7.student@lmti.edu");
    assert.equal(original.authDisplayNames.get("student-1").email, "phase7.student@lmti.edu");
  });

  it("duplicate email is rejected without touching existing records", async () => {
    store.seed("teachers", "teacher-1", {
      uid: "teacher-1", name: "Teacher One", role: "TEACHER", status: "ACTIVE",
      phone: "", address: "", email: "taken@lmti.edu",
    });
    const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    await assert.rejects(
      updateStudent(makeCtx(admin, { studentUid: "student-1", email: "taken@lmti.edu" })),
      (err) => err.code === "already-exists",
    );
    assert.notEqual(store.read("students", "student-one-1").email, "taken@lmti.edu");
  });

  it("ADMIN email change syncs for teacher and principal", async () => {
    const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    const t = await updateTeacher(makeCtx(admin, { teacherUid: "teacher-1", email: "NewTeacher@LMTI.edu" }));
    assert.equal(t.email, "newteacher@lmti.edu");
    assert.equal(store.read("teachers", "teacher-1").email, "newteacher@lmti.edu");

    // Seed principal in the principals collection for the update test
    store.seed("principals", "principal-1", {
      uid: "principal-1", name: "Principal One", role: "PRINCIPAL", status: "ACTIVE",
      email: "principal1@lmti.edu", loginId: "principal1@lmti.edu", phone: "9000000007", address: "",
    });

    const p = await updatePrincipal(makeCtx(admin, { principalUid: "principal-1", email: "NewPrincipal@LMTI.edu" }));
    assert.equal(p.email, "newprincipal@lmti.edu");
    assert.equal(store.read("principals", "principal-1").email, "newprincipal@lmti.edu");
    assert.equal(original.authDisplayNames.get("principal-1").email, "newprincipal@lmti.edu");
  });

  it("non-ADMIN callers cannot update emails (requireAdmin)", async () => {
    const teacher = { uid: "teacher-1", role: "TEACHER", status: "ACTIVE" };
    await assert.rejects(
      updateStudent(makeCtx(teacher, { studentUid: "student-1", email: "sneaky@lmti.edu" })),
      (err) => err.code === "permission-denied",
    );
  });
});

describe("Phase 7 principal deletion (ADMIN only)", () => {
  it("plan refuses self-deletion, last-principal deletion, and bad confirmation", () => {
    assert.throws(
      () => planPrincipalPermanentDeletion({ principalExists: true, isSelf: true, isLastPrincipal: false, loginId: "p@lmti.edu", expectedLoginId: "p@lmti.edu" }),
      (err) => err.code === "permission-denied",
    );
    assert.throws(
      () => planPrincipalPermanentDeletion({ principalExists: true, isSelf: false, isLastPrincipal: true, loginId: "p@lmti.edu", expectedLoginId: "p@lmti.edu" }),
      (err) => err.code === "failed-precondition",
    );
    assert.throws(
      () => planPrincipalPermanentDeletion({ principalExists: true, isSelf: false, isLastPrincipal: false, loginId: "p@lmti.edu", expectedLoginId: "wrong@lmti.edu" }),
      (err) => err.code === "invalid-argument",
    );
    const ok = planPrincipalPermanentDeletion({ principalExists: true, isSelf: false, isLastPrincipal: false, loginId: "p@lmti.edu", expectedLoginId: "P@LMTI.EDU" });
    assert.deepEqual(ok.collectionsToDelete, ["users"]);
  });

  it("ADMIN can permanently delete a non-last principal; PRINCIPAL caller cannot", async () => {
    store.seed("users", "principal-2", {
      uid: "principal-2", name: "Principal Two", role: "PRINCIPAL", status: "ACTIVE",
      email: "principal2@lmti.edu", loginId: "principal2@lmti.edu", phone: "9000000007", address: "",
    });
    store.seed("phone_index", "9000000007", { phoneNormalized: "9000000007", uid: "principal-2" });
    const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    await assert.rejects(
      permanentDeletePrincipal(makeCtx({ uid: "principal-2", role: "PRINCIPAL", status: "ACTIVE" }, { principalUid: "principal-2", loginId: "principal2@lmti.edu" })),
      (err) => err.code === "permission-denied",
    );
    const result = await permanentDeletePrincipal(
      makeCtx(admin, { principalUid: "principal-2", loginId: "principal2@lmti.edu" }),
    );
    assert.equal(result.deleted, true);
    assert.equal(store.read("users", "principal-2"), undefined);
    assert.equal(store.read("phone_index", "9000000007"), undefined);
    const audits = auditEntries();
    assert.ok(audits.some((a) => a.action === "USER_DELETED" && (a.details || {}).role === "PRINCIPAL"));
  });
});

describe("Phase 7 Correction Login ID resolution (resolveUsername)", () => {
  const seedLoginUsers = () => {
    store.seed("users", "student-1", {
      uid: "student-1", name: "Student One", role: "STUDENT", status: "ACTIVE",
      email: "student.manual@example.edu", loginId: "9601ELEC@LMIT", username: "9601",
      phone: "9000000001", address: "Hostel",
    });
    store.seed("users", "teacher-1", {
      uid: "teacher-1", name: "Teacher One", role: "TEACHER", status: "ACTIVE",
      email: "teacher.manual@example.edu", loginId: "ELEC@2035", username: "teacher1",
      phone: "", address: "",
    });
    store.seed("users", "principal-1", {
      uid: "principal-1", name: "Principal One", role: "PRINCIPAL", status: "ACTIVE",
      email: "principal.current@example.edu", loginId: "principal.old@example.edu",
      phone: "", address: "",
    });
    store.seed("users", "admin-1", {
      uid: "admin-1", name: "Admin One", role: "ADMIN", status: "ACTIVE",
      email: "admin.manual@example.edu", loginId: "ADMIN@LMIT",
      phone: "", address: "",
    });
  };
  const resolve = (identifier) => resolveUsername({ data: { username: identifier } });

  it("resolves STUDENT and TEACHER Login IDs to their real Auth email (case-insensitive)", async () => {
    seedLoginUsers();
    assert.deepEqual(await resolve("9601elec@lmit"), { email: "student.manual@example.edu" });
    assert.deepEqual(await resolve("ELEC@2035"), { email: "teacher.manual@example.edu" });
  });

  it("resolves genuine emails directly for every role (PRINCIPAL + ADMIN unchanged)", async () => {
    seedLoginUsers();
    assert.deepEqual(await resolve("student.manual@example.edu"), { email: "student.manual@example.edu" });
    assert.deepEqual(await resolve("teacher.manual@example.edu"), { email: "teacher.manual@example.edu" });
    assert.deepEqual(await resolve("principal.current@example.edu"), { email: "principal.current@example.edu" });
    assert.deepEqual(await resolve("admin.manual@example.edu"), { email: "admin.manual@example.edu" });
  });

  it("refuses Login-ID resolution for PRINCIPAL (email-only) with the generic error", async () => {
    seedLoginUsers();
    // A stale principal loginId that is email-shaped is echoed back as-is
    // (never mapped to the current email): Firebase Auth sign-in with the
    // old address then fails on its own. It must NOT resolve to the
    // current principal email.
    const echoed = await resolve("principal.old@example.edu");
    assert.deepEqual(echoed, { email: "principal.old@example.edu" });
    // A non-email-shaped principal Login ID is refused outright.
    store.seed("users", "principal-9", {
      uid: "principal-9", name: "Legacy Principal", role: "PRINCIPAL", status: "ACTIVE",
      email: "legacy.principal@example.edu", loginId: "PRINCIPAL1@LMIT",
      phone: "", address: "",
    });
    await assert.rejects(resolve("PRINCIPAL1@LMIT"), (err) => err.code === "unauthenticated");
  });

  it("keeps ADMIN Login ID resolution unchanged", async () => {
    seedLoginUsers();
    assert.deepEqual(await resolve("ADMIN@LMIT"), { email: "admin.manual@example.edu" });
  });

  it("unknown Login IDs get the generic anti-enumeration error", async () => {
    seedLoginUsers();
    await assert.rejects(resolve("9999NOPE@LMIT"), (err) => err.code === "unauthenticated" && /Invalid username or password/.test(err.message));
  });
});

describe("Phase 8 ADMIN self email + teacher credential stripping", () => {
  it("ADMIN can change own email via updateOwnProfile (Auth + Firestore sync)", async () => {
    const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    const result = await updateOwnProfile(makeCtx(admin, { email: "NewAdmin@Example.edu" }));
    assert.equal(result.email, "newadmin@example.edu");
    assert.equal(store.read("users", "admin-1").email, "newadmin@example.edu");
    assert.equal(original.authDisplayNames.get("admin-1").email, "newadmin@example.edu");
  });

  it("ADMIN self-email duplicate is rejected; PRINCIPAL self-email is field-denied", async () => {
    store.seed("users", "teacher-1", {
      uid: "teacher-1", name: "Teacher One", role: "TEACHER", status: "ACTIVE",
      phone: "", address: "", email: "taken.admin@example.edu",
    });
    store.seed("users", "admin-1", {
      uid: "admin-1", name: "Admin One", role: "ADMIN", status: "ACTIVE",
      phone: "", address: "", email: "me@example.edu",
    });
    const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    await assert.rejects(
      updateOwnProfile(makeCtx(admin, { email: "taken.admin@example.edu" })),
      (err) => err.code === "already-exists",
    );
    const principal = { uid: "principal-1", role: "PRINCIPAL", status: "ACTIVE" };
    await assert.rejects(
      updateOwnProfile(makeCtx(principal, { email: "sneaky@example.edu" })),
      (err) => err.code === "permission-denied",
    );
  });

  it("TEACHER getStudent response strips loginId; ADMIN retains it", async () => {
    store.seed("students", "student-one-1", {
      uid: "student-1", name: "Student One", role: "STUDENT", status: "ACTIVE",
      phone: "9000000001", address: "Hostel", email: "student.manual@example.edu",
      rollNumber: "9601", tradeId: "ELEC", loginId: "9601ELEC@LMIT",
    });
    store.seed("teacher_assignments", "trade_teacher-1_ELEC", {
      teacherUid: "teacher-1", tradeId: "ELEC", batchId: "",
    });
    const asTeacher = await getStudent({ data: { studentUid: "student-1" }, requireCaller: async () => ({ uid: "teacher-1", role: "TEACHER", status: "ACTIVE" }) });
    assert.equal(asTeacher.loginId, undefined);
    assert.equal(asTeacher.email, "student.manual@example.edu");
    const asAdmin = await getStudent({ data: { studentUid: "student-1" }, requireCaller: async () => ({ uid: "admin-1", role: "ADMIN", status: "ACTIVE" }) });
    assert.equal(asAdmin.loginId, "9601ELEC@LMIT");
  });

  it("TEACHER cannot export student credentials (403 before any rows)", async () => {
    store.seed("trades", "ELEC", { code: "ELEC", name: "Electrician", status: "ACTIVE" });
    const teacher = { uid: "teacher-1", role: "TEACHER", status: "ACTIVE" };
    await assert.rejects(
      exportTradeCredentials(makeCtx(teacher, { kind: "student", tradeId: "ELEC" })),
      (err) => err.code === "permission-denied",
    );
  });

  it("PRINCIPAL cannot permanently delete a teacher (403, requireAdmin)", async () => {
    const { permanentDeleteTeacher } = require("../src/handlers");
    const principal = { uid: "principal-1", role: "PRINCIPAL", status: "ACTIVE" };
    await assert.rejects(
      permanentDeleteTeacher(makeCtx(principal, { teacherUid: "teacher-1", loginId: "ELEC@2035" })),
      (err) => err.code === "permission-denied",
    );
    assert.ok(store.read("teachers", "teacher-1"));
  });
});

describe("assignRole ADMIN privilege escalation prevention", () => {
  it("blocks ADMIN assignment and does not modify the target", async () => {
    await assert.rejects(
      assignRole(
        makeCtx(
          { uid: "admin-1", role: "ADMIN", status: "ACTIVE" },
          { targetUid: "student-1", role: "ADMIN" },
        ),
      ),
      (err) => err.code === "permission-denied" && /ADMIN role is not allowed/.test(err.message),
    );
    assert.equal(claimsCalls.length, 0);
    assert.equal(store.read("users", "student-1").role, "STUDENT");
  });

  it("allows legitimate TEACHER assignment and updates claims plus profile", async () => {
    const result = await assignRole(
      makeCtx(
        { uid: "admin-1", role: "ADMIN", status: "ACTIVE" },
        { targetUid: "student-1", role: "TEACHER" },
      ),
    );

    assert.equal(result.role, "TEACHER");
    assert.equal(result.previousRole, "STUDENT");
    assert.deepEqual(claimsCalls, [{ uid: "student-1", claims: { role: "TEACHER" } }]);
    assert.equal(store.read("users", "student-1").role, "TEACHER");
    assert.ok(
      auditEntries().some(
        (entry) => entry && entry.action === "ROLE_ASSIGNED" && entry.details?.newRole === "TEACHER",
      ),
    );
  });

  it("blocks ADMIN assignment for PRINCIPAL, TEACHER and STUDENT callers", async () => {
    const callers = [
      { uid: "principal-1", role: "PRINCIPAL", status: "ACTIVE" },
      { uid: "teacher-1", role: "TEACHER", status: "ACTIVE" },
      { uid: "student-1", role: "STUDENT", status: "ACTIVE" },
    ];

    for (const caller of callers) {
      await assert.rejects(
        assignRole(
          makeCtx(caller, { targetUid: "student-1", role: "ADMIN" }),
        ),
        (err) => err.code === "permission-denied",
      );
    }

    assert.equal(claimsCalls.length, 0);
    assert.equal(store.read("users", "student-1").role, "STUDENT");
  });

  it("does not modify an existing ADMIN account or its role", async () => {
    store.seed("users", "admin-2", {
      uid: "admin-2",
      name: "Admin Two",
      role: "ADMIN",
      status: "ACTIVE",
      phone: "",
      address: "",
    });

    await assert.rejects(
      assignRole(
        makeCtx(
          { uid: "admin-1", role: "ADMIN", status: "ACTIVE" },
          { targetUid: "admin-2", role: "ADMIN" },
        ),
      ),
      (err) => err.code === "permission-denied" && /ADMIN role is not allowed/.test(err.message),
    );

    assert.equal(claimsCalls.length, 0);
    assert.equal(store.read("users", "admin-2").role, "ADMIN");
  });
});
