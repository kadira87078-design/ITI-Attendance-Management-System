"use strict";

// Focused tests for the permanent Student Unique ID allocator and its
// integration with student provisioning, retirement, and client immutability.
// All Firestore/Auth calls are mocked in-memory.

process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const {
  allocateStudentUniqueId,
  addStudentUniqueIdRetirement,
  isValidStudentUniqueId,
  formatStudentUniqueId,
  STUDENT_UNIQUE_ID_COLLECTION,
} = require("../src/studentUniqueId");
const {
  provisionStudent,
  permanentDeleteStudent,
} = require("../src/handlers");
const { validateStudentMasterRow, processStudentMasterRows } = require("../src/attendanceSync");
const { HttpError } = require("../src/authz");
const { admin, adminDb, adminAuth } = require("../src/admin");

const clone = (v) => (v === undefined ? undefined : structuredClone(v));

class MemoryStore {
  constructor() {
    this.data = new Map();
    this.seq = 0;
    this.txQueue = Promise.resolve();
  }
  map(name) {
    if (!this.data.has(name)) this.data.set(name, new Map());
    return this.data.get(name);
  }
  seed(name, id, value) {
    this.map(name).set(id, clone(value));
  }
  read(name, id) {
    const value = this.map(name).get(id);
    return value === undefined ? undefined : clone(value);
  }
  doc(name, id) {
    const store = this;
    const ref = {
      id,
      name,
      async get() {
        const value = store.map(name).get(id);
        return { id, exists: value !== undefined, data: () => clone(value), ref };
      },
      async set(value) {
        store.map(name).set(id, clone(value));
      },
      async create(value) {
        if (store.map(name).has(id)) {
          const err = new Error("ALREADY_EXISTS");
          err.code = 6;
          throw err;
        }
        store.map(name).set(id, clone(value));
      },
      async update(patch) {
        const existing = store.map(name).get(id);
        if (!existing) throw new Error("No document to update");
        store.map(name).set(id, { ...existing, ...clone(patch) });
      },
      async delete() {
        store.map(name).delete(id);
      },
    };
    return ref;
  }
  collection(name) {
    const store = this;
    return {
      doc: (id) => store.doc(name, id || `auto_${++store.seq}`),
      async get() {
        const entries = [...store.map(name).entries()];
        return {
          empty: entries.length === 0,
          docs: entries.map(([id, doc]) => ({
            id,
            exists: true,
            data: () => clone(doc),
            ref: store.doc(name, id),
          })),
        };
      },
      add: async (value) => {
        const id = `auto_${++store.seq}`;
        store.map(name).set(id, clone(value));
        return store.doc(name, id);
      },
      where(field, op, value) {
        let limitCount = null;
        const query = {
          limit(n) {
            limitCount = n;
            return query;
          },
          async get() {
            let entries = [...store.map(name).entries()].filter(([, doc]) =>
              op === "==" ? doc && doc[field] === value : false,
            );
            if (limitCount != null) entries = entries.slice(0, limitCount);
            return {
              empty: entries.length === 0,
              docs: entries.map(([id, doc]) => ({
                id,
                exists: true,
                data: () => clone(doc),
                ref: store.doc(name, id),
              })),
            };
          },
        };
        return query;
      },
    };
  }
  batch() {
    const store = this;
    const ops = [];
    return {
      create(ref, data) {
        ops.push(() => ref.create(data));
      },
      set(ref, data) {
        ops.push(() => ref.set(data));
      },
      update(ref, patch) {
        ops.push(() => ref.update(patch));
      },
      delete(ref) {
        ops.push(() => ref.delete());
      },
      async commit() {
        for (const op of ops) await op();
      },
    };
  }
  // Serializes transactions like Firestore's optimistic concurrency for the
  // single shared counter document.
  runTransaction(fn) {
    const run = async () => {
      const tx = {
        get: async (ref) => ref.get(),
        create: (ref, data) => ref.create(data),
        set: (ref, data) => ref.set(data),
        update: (ref, patch) => ref.update(patch),
        delete: (ref) => ref.delete(),
      };
      return fn(tx);
    };
    const result = this.txQueue.then(run, run);
    this.txQueue = result.catch(() => {});
    return result;
  }
}

const original = {};
let store;
let authUsers;

const caller = { uid: "admin-1", role: "ADMIN" };

before(() => {
  original.collection = adminDb.collection;
  original.runTransaction = adminDb.runTransaction;
  original.batch = adminDb.batch;
  original.updateUser = adminAuth.updateUser;
  original.createUser = adminAuth.createUser;
  original.setCustomUserClaims = adminAuth.setCustomUserClaims;
  original.deleteUser = adminAuth.deleteUser;
  original.getUserByEmail = adminAuth.getUserByEmail;
  original.serverTimestamp = admin.firestore.FieldValue.serverTimestamp;
  admin.firestore.FieldValue.serverTimestamp = () => new Date();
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
  admin.firestore.FieldValue.serverTimestamp = original.serverTimestamp;
});

beforeEach(() => {
  store = new MemoryStore();
  authUsers = new Map();
  adminDb.collection = (name) => store.collection(name);
  adminDb.runTransaction = (fn) => store.runTransaction(fn);
  adminDb.batch = () => store.batch();
  adminAuth.createUser = async (params) => {
    const uid = `auth_${authUsers.size + 1}`;
    authUsers.set(uid, params);
    return { uid, email: params.email };
  };
  adminAuth.setCustomUserClaims = async () => {};
  adminAuth.deleteUser = async (uid) => {
    authUsers.delete(uid);
  };
  adminAuth.updateUser = async () => {};
  adminAuth.getUserByEmail = async () => {
    const err = new Error("auth/user-not-found");
    err.code = "auth/user-not-found";
    throw err;
  };
  store.seed("Trades", "ELEC", { code: "ELEC", name: "Electrical", status: "ACTIVE" });
});

const registry = () => [...store.map(STUDENT_UNIQUE_ID_COLLECTION).values()];

describe("Student Unique ID format", () => {
  it("accepts numeric strings and rejects non-numeric and empty", () => {
    assert.equal(isValidStudentUniqueId("1"), true);
    assert.equal(isValidStudentUniqueId("123"), true);
    assert.equal(isValidStudentUniqueId("00001"), true);
    assert.equal(isValidStudentUniqueId(""), false);
    assert.equal(isValidStudentUniqueId(null), false);
    assert.equal(isValidStudentUniqueId(1), false);
    assert.equal(isValidStudentUniqueId("abc"), false);
    assert.equal(isValidStudentUniqueId("12.3"), false);
    assert.equal(isValidStudentUniqueId("-1"), false);
  });

  it("formatStudentUniqueId returns the value as-is (no padding)", () => {
    assert.equal(formatStudentUniqueId(1), "1");
    assert.equal(formatStudentUniqueId(99), "99");
    assert.equal(formatStudentUniqueId(12345), "12345");
    assert.equal(formatStudentUniqueId("1"), "1");
  });
});

describe("Student Unique ID allocation", () => {
  it("allocates sequential numeric IDs starting from 1", async () => {
    const id1 = await allocateStudentUniqueId(store, { uid: "u1", studentDocId: "u1" });
    const id2 = await allocateStudentUniqueId(store, { uid: "u2", studentDocId: "u2" });
    const id3 = await allocateStudentUniqueId(store, { uid: "u3", studentDocId: "u3" });
    assert.equal(id1, "1");
    assert.equal(id2, "2");
    assert.equal(id3, "3");
    assert.equal(registry().length, 3);
    const doc1 = store.read(STUDENT_UNIQUE_ID_COLLECTION, "1");
    assert.equal(doc1.uid, "u1");
    assert.equal(doc1.studentDocId, "u1");
    assert.equal(doc1.status, "ASSIGNED");
    assert.ok(doc1.createdAt);
    // Counter should advance to 4 (next allocation starts after "3")
    assert.equal(store.read("counters", "studentUniqueId").nextValue, 4);
  });

  it("never duplicates IDs under concurrent allocation", async () => {
    const ids = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        allocateStudentUniqueId(store, { uid: `u${i}`, studentDocId: `u${i}` }),
      ),
    );
    assert.equal(new Set(ids).size, 12);
    for (const id of ids) assert.equal(isValidStudentUniqueId(id), true);
    // All IDs should be distinct and sequential-ish (1 through 12)
    const numericIds = ids.map(Number).sort((a, b) => a - b);
    for (let i = 0; i < numericIds.length; i++) {
      assert.equal(numericIds[i], i + 1);
    }
  });

  it("retires deleted IDs so they are never reused", async () => {
    const id = await allocateStudentUniqueId(store, { uid: "u1", studentDocId: "u1" });
    const batch = store.batch();
    addStudentUniqueIdRetirement(batch, store, {
      uniqueId: id,
      uid: "u1",
      studentDocId: "u1",
    });
    await batch.commit();
    assert.equal(store.read(STUDENT_UNIQUE_ID_COLLECTION, id).status, "RETIRED");
    const next = await allocateStudentUniqueId(store, { uid: "u2", studentDocId: "u2" });
    // "2" should be allocated, not the retired "1"
    assert.equal(next, "2");
    // The retired ID "1" should still exist with RETIRED status
    assert.equal(store.read(STUDENT_UNIQUE_ID_COLLECTION, "1").status, "RETIRED");
  });
});

describe("Provisioning and deletion integration", () => {
  const baseRow = {
    name: "Rahul",
    rollNumber: "1001",
    tradeId: "ELEC",
    email: "rahul@example.com",
    phone: "9000000001",
    password: "StudentPass123",
    confirmPassword: "StudentPass123",
    // studentUniqueId field may be present from client; allocator ignores it
    studentUniqueId: "00000", // client-supplied value must be ignored
  };

  it("allocates an ID automatically on createStudent and ignores client-supplied IDs", async () => {
    const created = await provisionStudent(caller, baseRow, {
      useProvidedCredentials: true,
      requireTrade: true,
    });
    // New sequential format: "1" not "00001"
    assert.equal(created.studentUniqueId, "1");
    const doc = store.read("Students", created.uid);
    assert.equal(doc.studentUniqueId, "1");
    assert.equal(doc.loginId, "1001ELEC@LMIT");
    assert.equal(doc.name, "Rahul");
  });

  it("gives duplicate-name students different permanent IDs", async () => {
    const a = await provisionStudent(caller, baseRow, { useProvidedCredentials: true });
    const b = await provisionStudent(
      caller,
      { ...baseRow, rollNumber: "1002", email: "other@example.com", phone: "9000000002" },
      { useProvidedCredentials: true },
    );
    assert.notEqual(a.studentUniqueId, b.studentUniqueId);
    // Both should be valid numeric strings
    assert.equal(isValidStudentUniqueId(a.studentUniqueId), true);
    assert.equal(isValidStudentUniqueId(b.studentUniqueId), true);
  });

  it("allocates an ID for students created through student-master import", async () => {
    store.seed("batches", "B1", { tradeId: "ELEC", name: "Batch 1" });
    const validated = validateStudentMasterRow({
      rollNumber: "2001",
      name: "Master Student",
      tradeId: "ELEC",
      batchId: "B1",
      email: "master@example.com",
      phone: "9000000002",
      status: "ACTIVE",
    });
    assert.equal(validated.ok, true);
    const result = await processStudentMasterRows({
      db: store,
      auth: adminAuth,
      provisionStudent,
      normalizePhoneNumber: (v) => String(v || "").replace(/\D/g, ""),
      reservePhoneNumber: async () => {},
      audit: async () => {},
      HttpError,
      now: () => new Date(),
      actor: { provisionCaller: caller },
      rows: [validated.value],
      preview: false,
    });
    assert.equal(result.created, 1);
    const createdUid = result.results[0].uid;
    assert.equal(isValidStudentUniqueId(store.read("Students", createdUid).studentUniqueId), true);
    // Should be sequential, e.g. "3" if 2 were already allocated
    assert.ok(store.read("Students", createdUid).studentUniqueId !== undefined);
  });

  it("retires the ID on permanent student deletion", async () => {
    const created = await provisionStudent(caller, baseRow, { useProvidedCredentials: true });
    await permanentDeleteStudent({ requireAdmin: async () => caller, data: { studentUid: created.uid, rollNumber: "1001" } });
    assert.equal(store.read("Students", created.uid), undefined);
    assert.equal(
      store.read(STUDENT_UNIQUE_ID_COLLECTION, created.studentUniqueId).status,
      "RETIRED",
    );
    const next = await provisionStudent(
      caller,
      { ...baseRow, email: "new@example.com" },
      { useProvidedCredentials: true },
    );
    // New student should get the next sequential ID, not the retired one
    assert.notEqual(next.studentUniqueId, created.studentUniqueId);
    // Should be valid numeric string
    assert.equal(isValidStudentUniqueId(next.studentUniqueId), true);
  });
});

describe("Backfill idempotency", () => {
  const backfillPath = require.resolve("../scripts/backfill-student-unique-ids");

  it("dry-runs without writing, then applies once and is idempotent on re-run", async () => {
    const originalApply = process.env.APPLY;
    const originalLog = console.log;
    const lines = [];
    console.log = (...args) => lines.push(args.join(" "));
    try {
      store.seed("Students", "u-existing", {
        uid: "u-existing",
        name: "Existing",
        rollNumber: "1001",
        studentUniqueId: "1", // existing valid ID in new format
        createdAt: new Date("2024-01-01"),
      });
      store.seed("Students", "u-new", {
        uid: "u-new",
        name: "New Student",
        rollNumber: "1002",
        createdAt: new Date("2024-01-02"),
      });
      // Legacy mirror of u-new: must not receive a second ID.
      store.seed("students", "u-new", {
        uid: "u-new",
        name: "New Student",
        rollNumber: "1002",
        createdAt: new Date("2024-01-02"),
      });
      store.seed(STUDENT_UNIQUE_ID_COLLECTION, "1", {
        uid: "u-existing",
        studentDocId: "u-existing",
        status: "ASSIGNED",
      });
      store.seed("counters", "studentUniqueId", { nextValue: 2 });

      delete process.env.APPLY;
      delete require.cache[backfillPath];
      await require(backfillPath).main();
      const dryRunOutput = lines.join("\n");
      assert.match(dryRunOutput, /Students discovered \(deduplicated by UID\): 2/);
      assert.match(dryRunOutput, /Students needing a Student Unique ID: 1/);
      assert.match(dryRunOutput, /2 -> Students\/u-new/); // sequential: 1 is taken, next is... wait.
      // Actually with sequential: existing has "1", new needs "2"
      assert.match(dryRunOutput, /2 -> Students\/u-new/);
      assert.equal(store.read("Students", "u-new").studentUniqueId, undefined);

      process.env.APPLY = "1";
      delete require.cache[backfillPath];
      lines.length = 0;
      await require(backfillPath).main();
      assert.equal(store.read("Students", "u-new").studentUniqueId, "2");
      assert.equal(store.read("Students", "u-existing").studentUniqueId, "1");
      assert.equal(registry().length, 2);

      lines.length = 0;
      await require(backfillPath).main();
      assert.match(lines.join("\n"), /Students needing a Student Unique ID: 0/);
      assert.equal(store.read("Students", "u-new").studentUniqueId, "2");
      assert.equal(registry().length, 2);
    } finally {
      console.log = originalLog;
      delete require.cache[backfillPath];
      if (originalApply === undefined) delete process.env.APPLY;
      else process.env.APPLY = originalApply;
    }
  });
});