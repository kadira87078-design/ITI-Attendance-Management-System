"use strict";

/**
 * Focused unit tests for Admin OTP email delivery through the Resend HTTPS API.
 *
 * All Firestore/Auth/Resend calls are mocked in-memory. No real OTP is sent,
 * no account password is changed, and no production project is contacted.
 */

process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("crypto");
const {
  requestAdminPasswordReset,
  verifyAdminPasswordResetOtp,
  completeAdminPasswordReset,
} = require("../src/handlers");
const { admin, adminDb, adminAuth } = require("../src/admin");

const ADMIN_EMAIL = "abdulkadira87078@gmail.com";
const ADMIN_UID = "admin-resend-test";
const FAKE_API_KEY = "re_test_key_not_real";

const clone = (value) => (value === undefined ? undefined : structuredClone(value));

class MemoryStore {
  constructor() {
    this.data = new Map();
    this.seq = 0;
  }
  map(name) {
    if (!this.data.has(name)) this.data.set(name, new Map());
    return this.data.get(name);
  }
  seed(name, id, value) {
    this.map(name).set(id, clone(value));
  }
  doc(name, id) {
    const store = this;
    return {
      id,
      async get() {
        const value = store.map(name).get(id);
        return {
          id,
          exists: value !== undefined,
          data: () => clone(value),
          ref: store.doc(name, id),
        };
      },
      async set(value) {
        store.map(name).set(id, clone(value));
      },
      async update(patch) {
        const existing = store.map(name).get(id);
        if (!existing) throw new Error("Document not found");
        store.map(name).set(id, { ...existing, ...clone(patch) });
      },
      async delete() {
        store.map(name).delete(id);
      },
    };
  }
  collection(name) {
    const store = this;
    return {
      doc: (id) => store.doc(name, id || `auto_${++store.seq}`),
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
}

const original = {};
let store;
let fetchCalls;
let resendResponder;
let prevFetch;
let prevApiKey;
let authUpdates;

before(() => {
  original.collection = adminDb.collection;
  original.updateUser = adminAuth.updateUser;
  original.serverTimestamp = admin.firestore.FieldValue.serverTimestamp;
  admin.firestore.FieldValue.serverTimestamp = () => new Date();
});

after(() => {
  adminDb.collection = original.collection;
  adminAuth.updateUser = original.updateUser;
  admin.firestore.FieldValue.serverTimestamp = original.serverTimestamp;
  if (prevFetch === undefined) delete global.fetch;
  else global.fetch = prevFetch;
  if (prevApiKey === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = prevApiKey;
});

beforeEach(() => {
  store = new MemoryStore();
  fetchCalls = [];
  authUpdates = [];
  resendResponder = async () => ({ ok: true, status: 200, json: async () => ({ id: "email_test_id" }) });
  prevFetch = global.fetch;
  prevApiKey = process.env.RESEND_API_KEY;
  process.env.RESEND_API_KEY = FAKE_API_KEY;
  global.fetch = async (url, options) => {
    fetchCalls.push({ url, options });
    return resendResponder(url, options);
  };
  adminDb.collection = (name) => store.collection(name);
  adminAuth.updateUser = async (uid, patch) => {
    authUpdates.push({ uid, patch });
    return { uid };
  };
  store.seed("admins", ADMIN_UID, {
    uid: ADMIN_UID,
    name: "Admin Test",
    role: "ADMIN",
    status: "ACTIVE",
    email: ADMIN_EMAIL,
  });
});

const otpDocs = () => [...store.map("adminPasswordResetOtps").values()];

describe("Admin OTP email delivery via Resend HTTPS API", () => {
  it("requires RESEND_API_KEY and does not call Resend or store an OTP when missing", async () => {
    delete process.env.RESEND_API_KEY;
    await assert.rejects(
      requestAdminPasswordReset({ data: { email: ADMIN_EMAIL } }),
      /RESEND_API_KEY is missing/,
    );
    assert.equal(fetchCalls.length, 0);
    assert.equal(otpDocs().length, 0);
  });

  it("sends via Resend and stores only the SHA-256 OTP hash", async () => {
    const result = await requestAdminPasswordReset({ data: { email: ADMIN_EMAIL } });
    assert.deepEqual(result, { status: "sent", email: ADMIN_EMAIL });
    assert.equal(fetchCalls.length, 1);

    const call = fetchCalls[0];
    assert.equal(call.url, "https://api.resend.com/emails");
    assert.equal(call.options.method, "POST");
    assert.equal(call.options.headers.Authorization, `Bearer ${FAKE_API_KEY}`);
    assert.equal(call.options.headers["Content-Type"], "application/json");
    const body = JSON.parse(call.options.body);
    assert.equal(body.from, "onboarding@resend.dev");
    assert.deepEqual(body.to, [ADMIN_EMAIL]);
    assert.equal(body.subject, "ITI Attendance System - Admin password reset code");
    assert.match(body.text, /Your one-time password \(OTP\) is \d{6}\. It expires in 10 minutes\./);

    const docs = otpDocs();
    assert.equal(docs.length, 1);
    assert.equal(docs[0].kind, "otp");
    assert.equal(docs[0].used, false);
    assert.equal(docs[0].uid, ADMIN_UID);
    assert.equal(docs[0].email, ADMIN_EMAIL);
    assert.match(docs[0].otpHash, /^[a-f0-9]{64}$/);
    assert.ok(docs[0].expiresAt > Date.now() && docs[0].expiresAt <= Date.now() + 10 * 60 * 1000);
    assert.ok(!JSON.stringify(docs[0]).includes(body.text.match(/\d{6}/)[0]));
  });

  it("rejects a non-admin email before calling Resend", async () => {
    await assert.rejects(
      requestAdminPasswordReset({ data: { email: "teacher@example.com" } }),
      /No admin account found for that email\./,
    );
    assert.equal(fetchCalls.length, 0);
    assert.equal(otpDocs().length, 0);
  });

  it("rolls back the stored OTP when Resend returns an HTTP error", async () => {
    resendResponder = async () => ({ ok: false, status: 401, json: async () => ({ message: "invalid api key" }) });
    await assert.rejects(
      requestAdminPasswordReset({ data: { email: ADMIN_EMAIL } }),
      /Email service rejected the message \(HTTP 401\)\./,
    );
    assert.equal(otpDocs().length, 0);
  });

  it("treats an HTTP 200 response without a confirmation id as failure", async () => {
    resendResponder = async () => ({ ok: true, status: 200, json: async () => ({}) });
    await assert.rejects(
      requestAdminPasswordReset({ data: { email: ADMIN_EMAIL } }),
      /Email service did not confirm the message\./,
    );
    assert.equal(otpDocs().length, 0);
  });

  it("returns a safe error and rolls back when Resend is unreachable", async () => {
    resendResponder = async () => {
      throw new Error("network down");
    };
    await assert.rejects(
      requestAdminPasswordReset({ data: { email: ADMIN_EMAIL } }),
      /Could not reach the email service\./,
    );
    assert.equal(otpDocs().length, 0);
  });

  it("preserves single-use OTP verification, session validation and audit logging", async () => {
    await requestAdminPasswordReset({ data: { email: ADMIN_EMAIL } });
    const body = JSON.parse(fetchCalls[0].options.body);
    const otp = body.text.match(/\d{6}/)[0];
    const expectedHash = createHash("sha256").update(otp).digest("hex");
    // Ensure the session document has a strictly later createdAt than the OTP doc.
    await new Promise((resolve) => setTimeout(resolve, 5));

    await assert.rejects(
      verifyAdminPasswordResetOtp({ data: { email: ADMIN_EMAIL, otp: "000000" === otp ? "111111" : "000000" } }),
      /Incorrect OTP\./,
    );
    await assert.rejects(
      completeAdminPasswordReset({ data: { email: ADMIN_EMAIL, newPassword: "LongEnoughPass123", confirmNewPassword: "LongEnoughPass123" } }),
      /No verified password reset request/,
    );

    assert.deepEqual(
      await verifyAdminPasswordResetOtp({ data: { email: ADMIN_EMAIL, otp } }),
      { verified: true },
    );
    await assert.rejects(
      verifyAdminPasswordResetOtp({ data: { email: ADMIN_EMAIL, otp } }),
      /already been used|No password reset request found/,
    );

    await assert.rejects(
      completeAdminPasswordReset({ data: { email: ADMIN_EMAIL, newPassword: "Short", confirmNewPassword: "Short" } }),
      /at least 12 characters/,
    );
    await assert.rejects(
      completeAdminPasswordReset({ data: { email: ADMIN_EMAIL, newPassword: "LongEnoughPass123", confirmNewPassword: "DifferentPass1234" } }),
      /New passwords do not match\./,
    );

    const done = await completeAdminPasswordReset({
      data: { email: ADMIN_EMAIL, newPassword: "LongEnoughPass123", confirmNewPassword: "LongEnoughPass123" },
    });
    assert.deepEqual(done, { ok: true, uid: ADMIN_UID });
    assert.equal(authUpdates.length, 1);
    assert.equal(authUpdates[0].uid, ADMIN_UID);
    assert.equal(authUpdates[0].patch.password, "LongEnoughPass123");
    assert.equal(otpDocs().filter((d) => d.kind === "session").length, 0);
    assert.equal(otpDocs().filter((d) => d.kind === "otp" && d.used).length, 1);
    const audit = store.map("audit_logs");
    assert.equal(audit.size, 1);
    assert.equal([...audit.values()][0].action, "PASSWORD_RESET_ADMIN");
    assert.equal(expectedHash.length, 64);
  });
});
