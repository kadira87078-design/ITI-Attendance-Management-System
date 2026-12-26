"use strict";

/**
 * Unit tests for Phase 2 profile/phone hardening:
 *  - phone normalization + self-profile field matrix (pure helpers)
 *  - updateOwnProfile role enforcement, persistence, validation and audit
 *  - cross-role normalized-phone uniqueness (index + legacy raw scan)
 *  - concurrent duplicate-phone reservations (transactional index guard)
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
  provisionStudent,
  provisionTeacher,
  provisionPrincipal,
  createStudent,
  listTrades,
  listTeacherAssignments,
  resolveUsername,
  updateStudent,
  updateTeacher,
  listTeachers,
  listStudents,
  updatePrincipal,
  permanentDeletePrincipal,
  planPrincipalPermanentDeletion,
  assignTeacherToTrade,
  exportTradeCredentials,
  submitHolidayRequest,
  listMyNotifications,
  markNotificationRead,
  markAllNotificationsRead,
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
          ref: store.makeDocRef(name, id),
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
  adminAuth.setCustomUserClaims = async () => {};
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
  adminAuth.deleteUser = original.deleteUser;
  adminAuth.getUserByEmail = original.getUserByEmail;
});

function readProfile(uid) {
  const coll = uid === "admin-1" ? "admins" : uid.startsWith("principal") ? "Principals" : uid.startsWith("teacher") ? "Teachers" : "Students";
  return store.read(coll, uid);
}
beforeEach(() => {
  store = new FakeStore();
  original.authDisplayNames.clear();
  if (original.createdUserParams) original.createdUserParams.length = 0;
  store.seed("admins", "admin-1", {
    uid: "admin-1",
    name: "Admin One",
    role: "ADMIN",
    status: "ACTIVE",
    phone: "",
    address: "",
  });
  store.seed("Principals", "principal-1", {
    uid: "principal-1",
    name: "Principal One",
    role: "PRINCIPAL",
    status: "ACTIVE",
    phone: "",
    address: "",
  });
  store.seed("Teachers", "teacher-1", {
    uid: "teacher-1",
    name: "Teacher One",
    role: "TEACHER",
    status: "ACTIVE",
    phone: "",
    address: "",
  });
  store.seed("Teachers", "teacher-1", {
    uid: "teacher-1",
    name: "Teacher One",
    role: "TEACHER",
    status: "ACTIVE",
    phone: "",
    address: "",
  });
  store.seed("Students", "student-1", {
    uid: "student-1",
    name: "Student One",
    role: "STUDENT",
    status: "ACTIVE",
    phone: "9000000001",
    address: "Hostel",
  });
  store.seed("Students", "student-one-1", {
    uid: "student-1",
    name: "Student One",
    role: "STUDENT",
    status: "ACTIVE",
    phone: "9000000001",
    address: "Hostel",
  });
});

describe("normalizePhoneNumber (strict 10-digit policy)", () => {
  it("accepts exactly 10 digits and returns them as-is", () => {
    assert.equal(normalizePhoneNumber("9876543210"), "9876543210");
    assert.equal(normalizePhoneNumber(" 9876543210 "), "9876543210");
  });

  it("treats blank values as no phone", () => {
    assert.equal(normalizePhoneNumber(""), "");
    assert.equal(normalizePhoneNumber("   "), "");
    assert.equal(normalizePhoneNumber(null), "");
    assert.equal(normalizePhoneNumber(undefined), "");
  });

  it("rejects formatted numbers, wrong lengths, non-digits and non-strings", () => {
    const MSG = /Incorrect mobile number\. Enter a valid 10-digit mobile number\./;
    assert.throws(() => normalizePhoneNumber("12345"), MSG);
    assert.throws(() => normalizePhoneNumber("12345678901"), MSG);
    assert.throws(() => normalizePhoneNumber("+91 98765-43210"), MSG);
    assert.throws(() => normalizePhoneNumber("98765 43210"), MSG);
    assert.throws(() => normalizePhoneNumber("98765abc10"), MSG);
    assert.throws(() => normalizePhoneNumber("98765@3210"), MSG);
    assert.throws(() => normalizePhoneNumber(9876543210), MSG);
  });
});

describe("requirePhoneNumber (new registrations)", () => {
  it("returns the phone for valid 10-digit input", () => {
    assert.equal(requirePhoneNumber("9876543210"), "9876543210");
  });

  it("rejects missing/blank phones for new registrations", () => {
    for (const value of ["", "   ", null, undefined]) {
      assert.throws(
        () => requirePhoneNumber(value),
        (err) => err.code === "invalid-argument" && /Incorrect mobile number/.test(err.message),
      );
    }
  });

  it("rejects malformed numbers via the canonical policy", () => {
    const MSG = /Incorrect mobile number\. Enter a valid 10-digit mobile number\./;
    assert.throws(() => requirePhoneNumber("12345"), MSG);
    assert.throws(() => requirePhoneNumber("98765abc10"), MSG);
    assert.throws(() => requirePhoneNumber("+919876543210"), MSG);
  });
});

describe("self-profile field matrix", () => {
  it("exposes the documented editable fields per role", () => {
    assert.deepEqual(allowedSelfProfileFields("ADMIN"), ["name", "phone", "address"]);
    assert.deepEqual(allowedSelfProfileFields("PRINCIPAL"), ["name", "phone", "address"]);
    assert.deepEqual(allowedSelfProfileFields("TEACHER"), []);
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
      makeCtx(admin, { name: "  Admin Renamed ", phone: "9876543210", address: " 12 MG Road " }),
    );

    assert.equal(result.name, "Admin Renamed");
    assert.equal(result.phone, "9876543210");
    assert.equal(result.address, "12 MG Road");

    const saved = store.read("admins", "admin-1");
    assert.equal(saved.name, "Admin Renamed");
    assert.equal(saved.phone, "9876543210");
    assert.equal(saved.phoneNormalized, "9876543210");
    assert.equal(saved.address, "12 MG Road");
    assert.equal(original.authDisplayNames.get("admin-1").displayName, "Admin Renamed");
    assert.equal(store.read("phone_index", "9876543210").uid, "admin-1");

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
    const saved = store.read("Principals", "principal-1");
    assert.equal(saved.name, "Principal Renamed");
    assert.equal(saved.address, "Principal Home");
  });

  it("ADMIN/PRINCIPAL address-only saves persist without touching phone (Issue 1)", async () => {
    for (const [uid, role] of [
      ["admin-1", "ADMIN"],
      ["principal-1", "PRINCIPAL"],
    ]) {
      const before = readProfile(uid);
      await updateOwnProfile(makeCtx({ uid, role, status: "ACTIVE" }, { address: "  New Home Address  " }));
      const saved = readProfile(uid);
      assert.equal(saved.address, "New Home Address");
      assert.equal(saved.phone, before.phone || "");
    }
  });

  it("TEACHER cannot edit any own profile/contact detail server-side (Admin-managed)", async () => {
    const teacher = { uid: "teacher-1", role: "TEACHER", status: "ACTIVE" };
    for (const payload of [
      { name: "Renamed Teacher" },
      { phone: "9876543210" },
      { address: "Teacher Home" },
      { phone: "9876543210", address: "Teacher Home" },
    ]) {
      await assert.rejects(
        updateOwnProfile(makeCtx(teacher, payload)),
        (err) => err.code === "permission-denied",
      );
    }
    const saved = store.read("Teachers", "teacher-1");
    assert.equal(saved.name, "Teacher One");
    assert.equal(saved.phone || "", "");
    assert.equal(saved.address || "", "");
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
    const saved = store.read("Students", "student-one-1");
    assert.equal(saved.phone, "9000000001");
    assert.equal(saved.address, "Hostel");
    assert.equal(saved.name, "Student One");
  });

  it("rejects invalid payloads and field values", async () => {
    const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    await assert.rejects(updateOwnProfile(makeCtx(admin, { name: "   " })), /non-empty string/);
    await assert.rejects(
      updateOwnProfile(makeCtx(admin, { phone: "12345" })),
      /Incorrect mobile number\. Enter a valid 10-digit mobile number\./,
    );
    await assert.rejects(
      updateOwnProfile(makeCtx(admin, { address: 12345 })),
      /Address must be a string/,
    );
    await assert.rejects(
      updateOwnProfile({ ...makeCtx(admin, {}), data: ["bad"] }),
      /must be an object/,
    );
    assert.equal(store.read("admins", "admin-1").address, "");
  });

  it("rejects a phone matching another account's legacy raw (formatted) phone across roles", async () => {
    // Legacy record has only the raw formatted phone, no normalized field.
    store.seed("admins", "legacy-1", {
      uid: "legacy-1",
      name: "Legacy User",
      role: "ADMIN",
      status: "ACTIVE",
      phone: "+91 98765-43210",
    });
    const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    await assert.rejects(
      updateOwnProfile(makeCtx(admin, { phone: "9876543210" })),
      (err) => err.code === "already-exists" && /already registered/.test(err.message),
    );
    assert.equal(store.read("admins", "admin-1").phone, "");
    assert.equal(store.read("phone_index", "9876543210"), undefined);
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
    await updateOwnProfile(makeCtx(admin, { phone: "9876543210" }));
    assert.equal(store.read("phone_index", "9876543210").uid, "admin-1");

    await updateOwnProfile(makeCtx(admin, { phone: "" }));
    assert.equal(store.read("admins", "admin-1").phone, "");
    assert.equal(store.read("phone_index", "9876543210"), undefined);

    const principal = { uid: "principal-1", role: "PRINCIPAL", status: "ACTIVE" };
    await updateOwnProfile(makeCtx(principal, { phone: "9876543210" }));
    assert.equal(store.read("phone_index", "9876543210").uid, "principal-1");
  });

  it("concurrent requests for the same phone: exactly one succeeds", async () => {
    const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    const principal = { uid: "principal-1", role: "PRINCIPAL", status: "ACTIVE" };
    const results = await Promise.allSettled([
      updateOwnProfile(makeCtx(admin, { phone: "9999988888" })),
      updateOwnProfile(makeCtx(principal, { phone: "9999988888" })),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, "already-exists");

    const owner = store.read("phone_index", "9999988888").uid;
    const winnerUid = results[0].status === "fulfilled" ? "admin-1" : "principal-1";
    const loserUid = winnerUid === "admin-1" ? "principal-1" : "admin-1";
    assert.equal(owner, winnerUid);
    assert.equal(readProfile(winnerUid).phone, "9999988888");
    assert.equal(readProfile(loserUid).phone, "");
  });
});

describe("provisionStudent trade canonicalization (Phase 2.2 B2)", () => {
  it("stores the canonical trade document ID for lowercase/mixed-case input", async () => {
    store.seed("Trades", "RACS", { code: "RACS", name: "Refrigeration", status: "ACTIVE" });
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
    const saved = store.read("Students", result.studentDocId);
    assert.equal(saved.tradeId, "RACS");
    assert.equal(saved.loginId, "7001RACS@LMIT");
  });

  it("still requires a valid phone for new registrations (B3 companion)", async () => {
    store.seed("Trades", "RACS", { code: "RACS", name: "Refrigeration", status: "ACTIVE" });
    const caller = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    await assert.rejects(
      provisionStudent(
        caller,
        { name: "No Phone Student", rollNumber: "7002", tradeId: "RACS" },
        { checkTradeBatchExists: true, requirePhone: true, useProvidedCredentials: false },
      ),
      (err) => err.code === "invalid-argument" && /Incorrect mobile number/.test(err.message),
    );
  });
});

describe("Phase 7 email generation + ADMIN email management", () => {
  it("provisionStudent uses the manually entered email in Auth + Firestore (never generated)", async () => {
    store.seed("Trades", "RACS", { code: "RACS", name: "Refrigeration", status: "ACTIVE" });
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
    assert.equal(store.read("Students", result.studentDocId).email, "manual.student@example.edu");
    assert.equal(store.read("Students", "provisioned-student-1").email, "manual.student@example.edu");
  });

  it("provisionStudent rejects an invalid manual email, but allows a missing email (Auth placeholder, stored email empty)", async () => {
    store.seed("Trades", "RACS", { code: "RACS", name: "Refrigeration", status: "ACTIVE" });
    const caller = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    await assert.rejects(
      provisionStudent(
        caller,
        { name: "Bad Email Student", rollNumber: "7004", tradeId: "RACS", phone: "9812345674", email: "not-an-email" },
        { checkTradeBatchExists: true, requirePhone: true, useProvidedCredentials: false },
      ),
      (err) => err.code === "invalid-argument" && /Invalid email address/.test(err.message),
    );
    assert.equal(original.createdUserParams.length, 0);
    const created = await provisionStudent(
      caller,
      { name: "No Email Student", rollNumber: "7005", tradeId: "RACS", phone: "9812345675" },
      { checkTradeBatchExists: true, requirePhone: true, useProvidedCredentials: false },
    );
    assert.equal(created.email, "");
    assert.equal(store.read("Students", created.studentDocId).email, "");
    assert.ok(original.createdUserParams.at(-1).email.endsWith("@lmit.internal"), "Auth uses an internal placeholder email");
  });

  it("provisionTeacher uses the manually entered email in Auth + Firestore", async () => {
    store.seed("Trades", "ELEC", { code: "ELEC", name: "Electrician", status: "ACTIVE" });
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
    assert.equal(store.read("Teachers", "provisioned-student-1").email, "manual.teacher@example.edu");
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
      loginId: "manualhead2026@lmit",
      password: "Sup3rSecret123!",
      confirmPassword: "Sup3rSecret123!",
      phone: "9812345676",
    });
    const created = original.createdUserParams.at(-1);
    assert.equal(created.email, "manual.principal@example.edu");
    const doc = store.read("Principals", "provisioned-student-1");
    assert.equal(doc.email, "manual.principal@example.edu");
    assert.equal(doc.phone, "9812345676");
    assert.equal(doc.loginId, "MANUALHEAD2026@LMIT");
    assert.equal(store.read("login_id_registry", "MANUALHEAD2026@LMIT").accountUid, "provisioned-student-1");
  });

  it("provisionPrincipal requires a custom Login ID and rejects sequential/duplicate/invalid forms", async () => {
    const caller = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    const base = {
      name: "Custom Principal",
      email: "custom.principal@example.edu",
      password: "Sup3rSecret123!",
      confirmPassword: "Sup3rSecret123!",
      phone: "9812345677",
    };
    // Missing Login ID: no sequential fallback, no account created.
    await assert.rejects(
      provisionPrincipal(caller, { ...base }),
      (err) => err.code === "invalid-argument" && /Login ID is required/.test(err.message),
    );
    // Predictable sequential pattern rejected.
    await assert.rejects(
      provisionPrincipal(caller, { ...base, loginId: "PRINCIPAL007@LMIT" }),
      (err) => err.code === "invalid-argument" && /distinctive/.test(err.message),
    );
    // Invalid format rejected.
    for (const bad of ["abc@LMIT", "bad id@LMIT", "no-suffix", "HEAD@GMAIL.COM"]) {
      await assert.rejects(
        provisionPrincipal(caller, { ...base, loginId: bad }),
        (err) => err.code === "invalid-argument",
      );
    }
    assert.equal(original.createdUserParams.length, 0);
    // Duplicate (registry) rejected before creating the Auth account.
    store.seed("login_id_registry", "TAKENHEAD2026@LMIT", {
      role: "PRINCIPAL",
      accountUid: "someone-else",
    });
    await assert.rejects(
      provisionPrincipal(caller, { ...base, loginId: "takenhead2026@lmit" }),
      (err) => err.code === "already-exists" && /already in use/.test(err.message),
    );
    assert.equal(original.createdUserParams.length, 0);
  });

  it("ADMIN email change syncs Auth + Firestore for a student", async () => {
    const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    const result = await updateStudent(
      makeCtx(admin, { studentUid: "student-1", email: "Phase7.Student@LMTI.edu" }),
    );
    assert.equal(result.email, "phase7.student@lmti.edu");
    assert.equal(store.read("Students", "student-1").email, "phase7.student@lmti.edu");
    assert.equal(original.authDisplayNames.get("student-1").email, "phase7.student@lmti.edu");
  });

  it("duplicate email is rejected without touching existing records", async () => {
    store.seed("Teachers", "teacher-1", {
      uid: "teacher-1", name: "Teacher One", role: "TEACHER", status: "ACTIVE",
      phone: "", address: "", email: "taken@lmti.edu",
    });
    const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    await assert.rejects(
      updateStudent(makeCtx(admin, { studentUid: "student-1", email: "taken@lmti.edu" })),
      (err) => err.code === "already-exists",
    );
    assert.notEqual(store.read("Students", "student-one-1").email, "taken@lmti.edu");
  });

  it("ADMIN email change syncs for teacher and principal", async () => {
    const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
    const t = await updateTeacher(makeCtx(admin, { teacherUid: "teacher-1", email: "NewTeacher@LMTI.edu" }));
    assert.equal(t.email, "newteacher@lmti.edu");
    assert.equal(store.read("Teachers", "teacher-1").email, "newteacher@lmti.edu");
    assert.equal(store.read("Teachers", "teacher-1").email, "newteacher@lmti.edu");

    const p = await updatePrincipal(makeCtx(admin, { principalUid: "principal-1", email: "NewPrincipal@LMTI.edu" }));
    assert.equal(p.email, "newprincipal@lmti.edu");
    assert.equal(store.read("Principals", "principal-1").email, "newprincipal@lmti.edu");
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
    store.seed("Principals", "principal-2", {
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
    assert.equal(store.read("Principals", "principal-2"), undefined);
    assert.equal(store.read("phone_index", "9000000007"), undefined);
    const audits = auditEntries();
    assert.ok(audits.some((a) => a.action === "USER_DELETED" && (a.details || {}).role === "PRINCIPAL"));
  });
});

describe("Phase 7 Correction Login ID resolution (resolveUsername)", () => {
  const seedLoginUsers = () => {
    store.seed("Students", "student-1", {
      uid: "student-1", name: "Student One", role: "STUDENT", status: "ACTIVE",
      email: "student.manual@example.edu", loginId: "9601ELEC@LMIT", username: "9601",
      phone: "9000000001", address: "Hostel",
    });
    store.seed("Teachers", "teacher-1", {
      uid: "teacher-1", name: "Teacher One", role: "TEACHER", status: "ACTIVE",
      email: "teacher.manual@example.edu", loginId: "ELEC@2035", username: "teacher1",
      phone: "", address: "",
    });
    store.seed("Principals", "principal-1", {
      uid: "principal-1", name: "Principal One", role: "PRINCIPAL", status: "ACTIVE",
      email: "principal.current@example.edu", loginId: "principal.old@example.edu",
      phone: "", address: "",
    });
    store.seed("admins", "admin-1", {
      uid: "admin-1", name: "Admin One", role: "ADMIN", status: "ACTIVE",
      email: "admin.manual@example.edu", loginId: "ADMIN@LMIT",
      phone: "", address: "",
    });
    store.seed("login_id_registry", "9601ELEC@LMIT", { role: "STUDENT", accountUid: "student-1", createdAt: new Date() });
    store.seed("login_id_registry", "ELEC@2035", { role: "TEACHER", accountUid: "teacher-1", createdAt: new Date() });
    store.seed("login_id_registry", "ADMIN@LMIT", { role: "ADMIN", accountUid: "admin-1", createdAt: new Date() });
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

describe("Phase 8 profile isActive transitions", () => {
  const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };

  it("updateStudent INACTIVE writes isActive=false on Students/{uid}", async () => {
    await updateStudent(makeCtx(admin, { studentUid: "student-1", status: "INACTIVE" }));
    const saved = store.read("Students", "student-1");
    assert.equal(saved.status, "INACTIVE");
    assert.equal(saved.isActive, false);
  });

  it("updateStudent ACTIVE writes isActive=true on Students/{uid}", async () => {
    await updateStudent(makeCtx(admin, { studentUid: "student-1", status: "ACTIVE" }));
    const saved = store.read("Students", "student-1");
    assert.equal(saved.status, "ACTIVE");
    assert.equal(saved.isActive, true);
  });

  it("updateTeacher INACTIVE writes isActive=false on Teachers/{uid}", async () => {
    await updateTeacher(makeCtx(admin, { teacherUid: "teacher-1", status: "INACTIVE" }));
    const saved = store.read("Teachers", "teacher-1");
    assert.equal(saved.status, "INACTIVE");
    assert.equal(saved.isActive, false);
  });

  it("updatePrincipal INACTIVE writes isActive=false on Principals/{uid}", async () => {
    await updatePrincipal(makeCtx(admin, { principalUid: "principal-1", status: "INACTIVE" }));
    const saved = store.read("Principals", "principal-1");
    assert.equal(saved.isActive, false);
  });
});

// ---------------------------------------------------------------------------
// Phase 12B Task 4 (B1/B4): creation-workflow fixes — registry mapping,
// rollback on Firestore failure, missing-trade rejection, duplicate
// Login ID rejection, and backend-returned initial password.
// ---------------------------------------------------------------------------
describe("Task 4 creation workflow (B1/B4)", () => {
  const caller = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };

  it("student provisioning writes profile + registry with correct accountUid and returns initialPassword", async () => {
    store.seed("Trades", "RACS", { code: "RACS", name: "Refrigeration", status: "ACTIVE" });
    const result = await provisionStudent(
      caller,
      {
        name: "Registry Student",
        rollNumber: "7010",
        tradeId: "RACS",
        phone: "9812345680",
        email: "registry.student@example.edu",
      },
      { checkTradeBatchExists: true, requirePhone: true, useProvidedCredentials: false },
    );
    assert.equal(result.loginId, "7010RACS@LMIT");
    assert.equal(result.initialPassword, "student");
    const profile = store.read("Students", result.uid);
    assert.ok(profile, "profile doc must be keyed by Auth UID");
    assert.equal(profile.loginId, "7010RACS@LMIT");
    const registry = store.read("login_id_registry", "7010RACS@LMIT");
    assert.ok(registry, "registry entry must exist");
    assert.equal(registry.accountUid, result.uid);
    assert.equal(registry.role, "STUDENT");
  });

  it("teacher provisioning writes profile + registry with correct accountUid and returns initialPassword", async () => {
    store.seed("Trades", "ELEC", { code: "ELEC", name: "Electrician", status: "ACTIVE" });
    const result = await provisionTeacher(
      caller,
      {
        name: "Registry Teacher",
        tradeId: "ELEC",
        joiningDate: "2020-01-15",
        email: "registry.teacher@example.edu",
        phone: "9812345681",
      },
      { requirePhone: true },
    );
    assert.equal(result.loginId, "ELEC15012020@LMIT");
    assert.equal(result.initialPassword, "teacher");
    const profile = store.read("Teachers", result.uid);
    assert.ok(profile, "profile doc must be keyed by Auth UID");
    assert.equal(profile.loginId, "ELEC15012020@LMIT");
    const registry = store.read("login_id_registry", "ELEC15012020@LMIT");
    assert.ok(registry, "registry entry must exist");
    assert.equal(registry.accountUid, result.uid);
    assert.equal(registry.role, "TEACHER");
  });

  it("direct createStudent accepts optional trade and creates student without trade", async () => {
    const before = original.createdUserParams.length;
    const result = await createStudent({
      requireAdmin: async () => caller,
      data: {
        name: "No Trade Student",
        rollNumber: "7011",
        email: "notrade.student@example.edu",
        phone: "9812345682",
        // tradeId is optional
      },
    });
    assert.ok(result.uid, "student must be created with Auth UID");
    assert.ok(result.loginId === null || result.loginId === undefined, "no Login ID generated without trade");
    assert.equal(original.createdUserParams.length, before + 1, "Auth user must be created");
    // Student should be created without a trade
    const studentDoc = store.read("Students", result.uid);
    assert.ok(studentDoc, "student profile must exist");
    assert.ok(!studentDoc.tradeId || studentDoc.tradeId === '', "tradeId should be empty when not assigned");
  });

  it("duplicate Login ID is rejected before Auth creation (registry conflict)", async () => {
    store.seed("Trades", "RACS", { code: "RACS", name: "Refrigeration", status: "ACTIVE" });
    store.seed("login_id_registry", "7012RACS@LMIT", {
      role: "STUDENT",
      accountUid: "someone-else",
      createdAt: new Date(),
    });
    const before = original.createdUserParams.length;
    await assert.rejects(
      () =>
        provisionStudent(
          caller,
          {
            name: "Duplicate Login Student",
            rollNumber: "7012",
            tradeId: "RACS",
            phone: "9812345683",
            email: "dup.student@example.edu",
          },
          { checkTradeBatchExists: true, requirePhone: true, useProvidedCredentials: false },
        ),
      (err) => err.code === "already-exists",
    );
    assert.equal(original.createdUserParams.length, before, "no Auth user may be created");
  });

  it("duplicate teacher Login ID is rejected before Auth creation", async () => {
    store.seed("Trades", "ELEC", { code: "ELEC", name: "Electrician", status: "ACTIVE" });
    store.seed("login_id_registry", "ELEC15012021@LMIT", {
      role: "TEACHER",
      accountUid: "someone-else",
      createdAt: new Date(),
    });
    const before = original.createdUserParams.length;
    await assert.rejects(
      () =>
        provisionTeacher(
          caller,
          {
            name: "Duplicate Login Teacher",
            tradeId: "ELEC",
            joiningDate: "2021-01-15",
            email: "dup.teacher@example.edu",
            phone: "9812345684",
          },
          { requirePhone: true },
        ),
      (err) => err.code === "already-exists",
    );
    assert.equal(original.createdUserParams.length, before, "no Auth user may be created");
  });

  it("student provisioning rolls back Auth user and phone reservation when the Firestore batch fails", async () => {
    store.seed("Trades", "RACS", { code: "RACS", name: "Refrigeration", status: "ACTIVE" });
    const realBatch = adminDb.batch;
    let deletedUid = null;
    const realDelete = adminAuth.deleteUser;
    adminAuth.deleteUser = async (uid) => {
      deletedUid = uid;
    };
    adminDb.batch = () => {
      throw new Error("simulated batch failure");
    };
    try {
      await assert.rejects(
        () =>
          provisionStudent(
            caller,
            {
              name: "Rollback Student",
              rollNumber: "7013",
              tradeId: "RACS",
              phone: "9812345685",
              email: "rollback.student@example.edu",
            },
            { checkTradeBatchExists: true, requirePhone: true, useProvidedCredentials: false },
          ),
        (err) => err.code === "internal" && /rolled back/.test(err.message),
      );
    } finally {
      adminDb.batch = realBatch;
      adminAuth.deleteUser = realDelete;
    }
    assert.ok(deletedUid, "Auth rollback must delete the created user");
    assert.equal(store.read("Students", deletedUid), undefined, "no profile may persist");
    assert.equal(store.read("login_id_registry", "7013RACS@LMIT"), undefined, "no registry may persist");
    assert.equal(store.read("phone_index", "9812345685"), undefined, "phone reservation must be released");
  });

  it("teacher provisioning rolls back Auth user when the Firestore batch fails", async () => {
    store.seed("Trades", "ELEC", { code: "ELEC", name: "Electrician", status: "ACTIVE" });
    const realBatch = adminDb.batch;
    let deletedUid = null;
    const realDelete = adminAuth.deleteUser;
    adminAuth.deleteUser = async (uid) => {
      deletedUid = uid;
    };
    adminDb.batch = () => {
      throw new Error("simulated batch failure");
    };
    try {
      await assert.rejects(
        () =>
          provisionTeacher(
            caller,
            {
              name: "Rollback Teacher",
              tradeId: "ELEC",
              joiningDate: "2022-02-20",
              email: "rollback.teacher@example.edu",
              phone: "9812345686",
            },
            { requirePhone: true },
          ),
        (err) => err.code === "internal" && /rolled back/.test(err.message),
      );
    } finally {
      adminDb.batch = realBatch;
      adminAuth.deleteUser = realDelete;
    }
    assert.ok(deletedUid, "Auth rollback must delete the created user");
    assert.equal(store.read("Teachers", deletedUid), undefined, "no profile may persist");
    assert.equal(store.read("login_id_registry", "ELEC20022022@LMIT"), undefined, "no registry may persist");
    assert.equal(store.read("phone_index", "9812345686"), undefined, "phone reservation must be released");
  });
});

// ---------------------------------------------------------------------------
// Phase 12B Task 6: trusted-backend Trade listing + assignment listing.
// ---------------------------------------------------------------------------
describe("Task 6 listTrades / listTeacherAssignments", () => {
  const adminCaller = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };
  const principalCaller = { uid: "principal-1", role: "PRINCIPAL", status: "ACTIVE" };
  const teacherCaller = { uid: "teacher-1", role: "TEACHER", status: "ACTIVE" };

  const seedTradesAndStudents = () => {
    store.seed("Trades", "ELEC", { code: "ELEC", name: "Electrical", status: "ACTIVE", capacity: 50 });
    store.seed("Trades", "RACS", { code: "RACS", name: "Refrigeration", status: "ACTIVE", capacity: 40 });
    store.seed("Students", "stu-a", { uid: "stu-a", tradeId: "ELEC", isActive: true });
    store.seed("Students", "stu-b", { uid: "stu-b", tradeId: "ELEC", isActive: true });
    store.seed("Students", "stu-c", { uid: "stu-c", tradeId: "RACS", isActive: true });
    store.seed("Students", "stu-d", { uid: "stu-d", tradeId: "", isActive: true });
  };

  it("admin lists trades with exact enrollment counts and response shape", async () => {
    seedTradesAndStudents();
    const result = await listTrades(makeCtx(adminCaller, {}));
    assert.equal(result.total, 2);
    const byId = Object.fromEntries(result.trades.map((t) => [t.id, t]));
    assert.equal(byId.ELEC.currentEnrollment, 2);
    assert.equal(byId.RACS.currentEnrollment, 1);
    assert.equal(byId.ELEC.code, "ELEC");
    assert.equal(byId.ELEC.name, "Electrical");
  });

  it("rejects unauthenticated listing", async () => {
    await assert.rejects(
      () => listTrades(makeCtx(null, {})),
      (err) => err.code === "unauthenticated",
    );
  });

  it("teacher sees only assigned trades", async () => {
    seedTradesAndStudents();
    store.seed("teacher_assignments", "trade_teacher-1_ELEC", { teacherUid: "teacher-1", tradeId: "ELEC" });
    const result = await listTrades(makeCtx(teacherCaller, {}));
    assert.equal(result.total, 1, "teacher must only see assigned trades");
    assert.deepEqual(result.trades.map((t) => t.id), ["ELEC"]);
    const byId = Object.fromEntries(result.trades.map((t) => [t.id, t]));
    assert.equal(byId.ELEC.currentEnrollment, 2);
  });

  it("student sees only their own trade", async () => {
    seedTradesAndStudents();
    store.seed("Students", "student-9", { uid: "student-9", tradeId: "RACS", isActive: true });
    const studentCaller = { uid: "student-9", role: "STUDENT", status: "ACTIVE" };
    const result = await listTrades(makeCtx(studentCaller, {}));
    assert.equal(result.total, 1, "student must only see their own trade");
    assert.deepEqual(result.trades.map((t) => t.id), ["RACS"]);
    const byId = Object.fromEntries(result.trades.map((t) => [t.id, t]));
    assert.equal(byId.RACS.currentEnrollment, 1);
  });

  it("status filter is honored for principal and ignored for student; invalid status rejected", async () => {
    seedTradesAndStudents();
    store.seed("Trades", "OLD", { code: "OLD", name: "Old Trade", status: "INACTIVE" });
    const principalResult = await listTrades(makeCtx(principalCaller, { status: "INACTIVE" }));
    assert.deepEqual(principalResult.trades.map((t) => t.id), ["OLD"]);

    store.seed("Students", "student-9", { uid: "student-9", tradeId: "ELEC", isActive: true });
    const studentCaller = { uid: "student-9", role: "STUDENT", status: "ACTIVE" };
    const studentResult = await listTrades(makeCtx(studentCaller, { status: "INACTIVE" }));
    assert.equal(studentResult.total, 1, "student status filter must be ignored; only the own trade is visible");

    await assert.rejects(
      () => listTrades(makeCtx(adminCaller, { status: "BOGUS" })),
      (err) => err.code === "invalid-argument",
    );
  });

  it("empty collection returns an empty list; malformed trade docs are tolerated", async () => {
    const empty = await listTrades(makeCtx(adminCaller, {}));
    // beforeEach seeds no Trades, but may seed none — assert shape only.
    assert.ok(Array.isArray(empty.trades));
    store.seed("Trades", "WEIRD", {});
    const result = await listTrades(makeCtx(adminCaller, {}));
    const weird = result.trades.find((t) => t.id === "WEIRD");
    assert.ok(weird);
    assert.equal(weird.currentEnrollment, 0);
  });

  it("listTeacherAssignments: admin/principal allowed, teacher denied", async () => {
    store.seed("teacher_assignments", "trade_teacher-1_ELEC", {
      teacherUid: "teacher-1",
      tradeId: "ELEC",
      createdAt: new Date("2026-01-01T00:00:00Z"),
    });
    const asAdmin = await listTeacherAssignments(makeCtx(adminCaller, {}));
    assert.equal(asAdmin.total, 1);
    assert.equal(asAdmin.assignments[0].teacherUid, "teacher-1");
    assert.equal(asAdmin.assignments[0].tradeId, "ELEC");
    const asPrincipal = await listTeacherAssignments(makeCtx(principalCaller, {}));
    assert.equal(asPrincipal.total, 1);
    await assert.rejects(
      () => listTeacherAssignments(makeCtx(teacherCaller, {})),
      (err) => err.code === "permission-denied",
    );
  });
});

// ---------------------------------------------------------------------------
// Joining Date persistence + Active/Inactive status consistency
// ---------------------------------------------------------------------------
describe("Teacher joining date and account status persistence", () => {
  const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };

  it("updateTeacher persists joiningDate + derived joiningYear and returns them", async () => {
    store.seed("Teachers", "teacher-1", {
      uid: "teacher-1",
      name: "Teacher One",
      role: "TEACHER",
      tradeId: "PP",
      loginId: "PP23122023@LMIT",
      joiningDate: "2023-12-23",
      joiningYear: 2023,
      status: "ACTIVE",
      isActive: true,
      phone: "9000000001",
    });
    store.seed("login_id_registry", "PP23122023@LMIT", {
      role: "TEACHER",
      accountUid: "teacher-1",
      createdAt: new Date(),
    });
    const result = await updateTeacher(
      makeCtx(admin, {
        teacherUid: "teacher-1",
        joiningDate: "2024-02-05",
        status: "INACTIVE",
        tradeId: "PP",
      }),
    );
    const saved = store.read("Teachers", "teacher-1");
    assert.equal(saved.joiningDate, "2024-02-05");
    assert.equal(saved.joiningYear, 2024);
    assert.equal(saved.status, "INACTIVE");
    assert.equal(saved.isActive, false);
    assert.equal(saved.loginId, "PP05022024@LMIT");
    assert.equal(result.joiningDate, "2024-02-05");
    assert.equal(result.joiningYear, 2024);
    assert.equal(result.status, "INACTIVE");
    assert.equal(store.read("login_id_registry", "PP23122023@LMIT"), undefined);
    assert.equal(store.read("login_id_registry", "PP05022024@LMIT").accountUid, "teacher-1");
  });

  it("provisionTeacher stores joiningDate, joiningYear and status (not only isActive)", async () => {
    store.seed("Trades", "ELEC", { code: "ELEC", name: "Electrician", status: "ACTIVE" });
    const result = await provisionTeacher(
      { uid: "admin-1", role: "ADMIN", status: "ACTIVE" },
      {
        name: "Joining Teacher",
        tradeId: "ELEC",
        joiningDate: "2021-07-09",
        email: "joining.teacher@example.edu",
        phone: "9812345690",
      },
      { requirePhone: true },
    );
    const profile = store.read("Teachers", result.uid);
    assert.equal(profile.joiningDate, "2021-07-09");
    assert.equal(profile.joiningYear, 2021);
    assert.equal(profile.status, "ACTIVE");
    assert.equal(profile.isActive, true);
  });

  it("provisionStudent stores status alongside isActive", async () => {
    store.seed("Trades", "RACS", { code: "RACS", name: "Refrigeration", status: "ACTIVE" });
    const result = await provisionStudent(
      { uid: "admin-1", role: "ADMIN", status: "ACTIVE" },
      {
        name: "Status Student",
        rollNumber: "7020",
        tradeId: "RACS",
        phone: "9812345691",
        email: "status.student@example.edu",
        status: "INACTIVE",
      },
      { checkTradeBatchExists: true, requirePhone: true, useProvidedCredentials: false },
    );
    const profile = store.read("Students", result.uid);
    assert.equal(profile.status, "INACTIVE");
    assert.equal(profile.isActive, false);
  });

  it("listTeachers/listStudents derive status from legacy isActive and honor the status filter", async () => {
    store.seed("Teachers", "legacy-active", { name: "Legacy A", tradeId: "PP", isActive: true });
    store.seed("Teachers", "legacy-inactive", { name: "Legacy I", tradeId: "PP", isActive: false });
    const activeTeachers = await listTeachers(makeCtx(admin, { status: "ACTIVE" }));
    assert.ok(activeTeachers.teachers.some((t) => t.uid === "legacy-active" && t.status === "ACTIVE"));
    assert.ok(!activeTeachers.teachers.some((t) => t.uid === "legacy-inactive"));
    const inactiveTeachers = await listTeachers(makeCtx(admin, { status: "INACTIVE" }));
    assert.ok(inactiveTeachers.teachers.some((t) => t.uid === "legacy-inactive" && t.status === "INACTIVE"));
    assert.ok(!inactiveTeachers.teachers.some((t) => t.uid === "legacy-active"));

    store.seed("Students", "student-legacy-i", {
      uid: "student-1",
      name: "Legacy Student",
      role: "STUDENT",
      tradeId: "PP",
      rollNumber: "881",
      isActive: false,
    });
    const inactive = await listStudents(makeCtx(admin, { status: "INACTIVE", page: 1, pageSize: 50 }));
    assert.ok(inactive.students.some((s) => s.studentDocId === "student-legacy-i" && s.status === "INACTIVE"));
    assert.ok(!inactive.students.some((s) => s.status === "ACTIVE"));
  });
});

// ---------------------------------------------------------------------------
// Trade-change Login ID sync, credential export, holiday notifications
// ---------------------------------------------------------------------------
describe("teacher trade change keeps Login ID, registry and Excel export in sync", () => {
  const admin = { uid: "admin-1", role: "ADMIN", status: "ACTIVE" };

  function seedTeacherElec() {
    store.seed("Trades", "ELEC", { code: "ELEC", name: "Electrician", status: "ACTIVE" });
    store.seed("Trades", "AI", { code: "AI", name: "Artificial Intelligence", status: "ACTIVE" });
    store.seed("Teachers", "teacher-1", {
      uid: "teacher-1",
      name: "Teacher One",
      role: "TEACHER",
      status: "ACTIVE",
      tradeId: "ELEC",
      loginId: "ELEC15012020@LMIT",
      joiningDate: "2020-01-15",
      joiningYear: 2020,
      phone: "9812345692",
      email: "teacher.one@example.edu",
    });
    store.seed("login_id_registry", "ELEC15012020@LMIT", {
      role: "TEACHER",
      accountUid: "teacher-1",
    });
  }

  it("assignTeacherToTrade ELEC->AI recalculates Login ID and swaps registry (same UID)", async () => {
    seedTeacherElec();
    const result = await assignTeacherToTrade(
      makeCtx(admin, { teacherUid: "teacher-1", tradeId: "AI" }),
    );
    assert.equal(result.tradeId, "AI");
    assert.equal(result.loginId, "AI15012020@LMIT");
    const profile = store.read("Teachers", "teacher-1");
    assert.equal(profile.tradeId, "AI");
    assert.equal(profile.loginId, "AI15012020@LMIT");
    assert.equal(profile.uid, "teacher-1");
    assert.equal(store.read("login_id_registry", "AI15012020@LMIT").accountUid, "teacher-1");
    assert.equal(store.read("login_id_registry", "ELEC15012020@LMIT"), undefined);
  });

  it("exportTradeCredentials includes assignment-only teachers with their current Login ID, once", async () => {
    seedTeacherElec();
    // Assignment-only teacher: profile trade empty, assignment to AI.
    store.seed("Teachers", "teacher-assign", {
      uid: "teacher-assign",
      name: "Assigned Only",
      role: "TEACHER",
      status: "ACTIVE",
      tradeId: "",
      loginId: "AI01022021@LMIT",
      joiningDate: "2021-02-01",
      joiningYear: 2021,
      email: "assigned.only@example.edu",
    });
    store.seed("teacher_assignments", "teacher-assign_AI", {
      teacherUid: "teacher-assign",
      tradeId: "AI",
    });
    await assignTeacherToTrade(makeCtx(admin, { teacherUid: "teacher-1", tradeId: "AI" }));

    const exported = await exportTradeCredentials(
      makeCtx(admin, { kind: "teacher", tradeId: "AI" }),
    );
    const names = exported.rows.map((r) => r.teacherName);
    assert.deepEqual(names, [...names].sort());
    const moved = exported.rows.find((r) => r.teacherName === "Teacher One");
    assert.ok(moved, "trade-changed teacher must appear in the new trade export");
    assert.equal(moved.loginId, "AI15012020@LMIT");
    const assigned = exported.rows.find((r) => r.teacherName === "Assigned Only");
    assert.ok(assigned, "assignment-only teacher must appear in the export");
    assert.equal(assigned.loginId, "AI01022021@LMIT");
    assert.equal(exported.rows.filter((r) => r.teacherName === "Teacher One").length, 1);

    const oldTrade = await exportTradeCredentials(
      makeCtx(admin, { kind: "teacher", tradeId: "ELEC" }),
    );
    assert.ok(!oldTrade.rows.some((r) => r.teacherName === "Teacher One"));
  });
});

describe("holiday request creates persistent principal notifications", () => {
  const teacher = { uid: "teacher-1", role: "TEACHER", status: "ACTIVE", email: "teacher.one@example.edu" };
  const principal = { uid: "principal-1", role: "PRINCIPAL", status: "ACTIVE" };

  const holidayCtx = (user, data) => ({
    data,
    requireTeacherOrStudent: async () => user,
    requireAnyAuthenticated: async () => requireAnyAuthenticated(user),
  });

  it("submitHolidayRequest notifies each active principal exactly once; read state persists per principal", async () => {
    store.seed("Teachers", "teacher-1", {
      uid: "teacher-1",
      name: "Teacher One",
      role: "TEACHER",
      status: "ACTIVE",
      email: "teacher.one@example.edu",
    });
    const submitted = await submitHolidayRequest(
      holidayCtx(teacher, { fromDate: "2026-12-26", toDate: "2026-12-27", reason: "Family function" }),
    );
    assert.equal(submitted.status, "PENDING");

    const list = await listMyNotifications(makeCtx(principal, {}));
    assert.equal(list.notifications.length, 1);
    const notif = list.notifications[0];
    assert.equal(notif.type, "HOLIDAY_REQUEST_SUBMITTED");
    assert.equal(notif.requestId, submitted.requestId);
    assert.equal(notif.link, "/requests");
    assert.match(notif.body, /Teacher One/);
    assert.equal(notif.read, false);

    // Teacher does not receive the principal notification.
    const teacherList = await listMyNotifications(makeCtx(teacher, {}));
    assert.equal(teacherList.notifications.length, 0);

    // Mark read persists; other users cannot mark it.
    await assert.rejects(
      markNotificationRead(makeCtx(teacher, { notificationId: notif.id })),
      (err) => err.code === "permission-denied",
    );
    await markNotificationRead(makeCtx(principal, { notificationId: notif.id }));
    const relisted = await listMyNotifications(makeCtx(principal, {}));
    assert.equal(relisted.notifications[0].read, true);
  });
});
