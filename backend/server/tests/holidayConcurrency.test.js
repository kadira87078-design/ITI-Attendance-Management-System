"use strict";

/**
 * Holiday-decision concurrency tests (LOCAL EMULATOR ONLY, opt-in).
 *
 *   $env:HOLIDAY_CONCURRENCY_ITEST = "1"
 *   $env:HOLIDAY_ITEST_PASSWORD = "<emulator-only test password>"
 *   npm.cmd test
 *
 * Verifies decideHolidayRequest's transactional PENDING guard: a sequential
 * duplicate decision is refused, and simultaneous conflicting decisions
 * (approve vs reject) cannot both succeed. Uses its own throwaway
 * principal Auth user + users doc, removed afterwards. Skipped by default
 * so the hermetic unit run stays emulator-free.
 */

process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
process.env.FIREBASE_AUTH_EMULATOR_HOST =
  process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
process.env.FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || "demo-iti";

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");

const enabled =
  process.env.HOLIDAY_CONCURRENCY_ITEST === "1" && process.env.HOLIDAY_ITEST_PASSWORD;

const { decideHolidayRequest } = require("../src/handlers");
const { getCallerUser, requirePrincipal, requireAdmin } = require("../src/authz");
const { adminAuth, adminDb } = require("../src/admin");

describe("holiday decision concurrency (emulator, opt-in)", { skip: !enabled }, () => {
  const fx = {};
  const REQ1 = "hardening-decide-sequential";
  const REQ2 = "hardening-decide-concurrent";

  const seedRequest = (id) =>
    adminDb.collection("holiday_requests").doc(id).set({
      requesterUid: "hardening-teacher-uid",
      requesterRole: "TEACHER",
      requesterName: "Hardening Teacher",
      fromDate: "2099-01-01",
      toDate: "2099-01-02",
      reason: "concurrency-itest",
      tradeId: "",
      status: "PENDING",
      decidedBy: null,
      decidedAt: null,
      decisionRemark: null,
    });

  const ctxFor = (uid, data) => ({
    data,
    requirePrincipal: async () => requirePrincipal(await getCallerUser(uid)),
    requireAdmin: async () => requireAdmin(await getCallerUser(uid)),
  });

  before(async () => {
    const email = "hardening-principal@test.local";
    let user;
    try {
      user = await adminAuth.createUser({
        email,
        password: process.env.HOLIDAY_ITEST_PASSWORD,
        emailVerified: true,
      });
    } catch (err) {
      if (err && err.code === "auth/email-already-exists") {
        user = await adminAuth.getUserByEmail(email);
      } else throw err;
    }
    fx.principalUid = user.uid;
    await adminAuth.setCustomUserClaims(user.uid, { role: "PRINCIPAL" });
    await adminDb.collection("users").doc(user.uid).set({
      uid: user.uid,
      email,
      name: "Hardening Principal",
      loginId: email,
      role: "PRINCIPAL",
      status: "ACTIVE",
    });
    await seedRequest(REQ1);
    await seedRequest(REQ2);
  });

  after(async () => {
    for (const id of [REQ1, REQ2]) {
      await adminDb.collection("holiday_requests").doc(id).delete().catch(() => {});
    }
    const audits = await adminDb
      .collection("audit_logs")
      .where("targetUid", "in", [REQ1, REQ2])
      .get()
      .catch(() => null);
    if (audits) {
      await Promise.all(audits.docs.map((d) => d.ref.delete())).catch(() => {});
    }
    if (fx.principalUid) {
      await adminDb.collection("users").doc(fx.principalUid).delete().catch(() => {});
      await adminAuth.deleteUser(fx.principalUid).catch(() => {});
    }
  });

  it("sequential duplicate decision is refused (412)", async () => {
    const first = await decideHolidayRequest(
      ctxFor(fx.principalUid, { requestId: REQ1, decision: "APPROVED" }),
    );
    assert.equal(first.status, "APPROVED");
    await assert.rejects(
      decideHolidayRequest(ctxFor(fx.principalUid, { requestId: REQ1, decision: "REJECTED" })),
      (err) => err && (err.code === "failed-precondition" || err.statusCode === 412),
    );
  });

  it("simultaneous conflicting decisions cannot both succeed", async () => {
    const results = await Promise.allSettled([
      decideHolidayRequest(ctxFor(fx.principalUid, { requestId: REQ2, decision: "APPROVED" })),
      decideHolidayRequest(ctxFor(fx.principalUid, { requestId: REQ2, decision: "REJECTED" })),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1, `expected exactly one success: ${JSON.stringify(results.map((r) => r.status))}`);
    assert.equal(rejected.length, 1);
    const reason = rejected[0].reason;
    assert.ok(
      reason &&
        (reason.code === "failed-precondition" ||
          reason.statusCode === 412 ||
          /not pending|aborted|contention/i.test(String(reason.message || ""))),
      `loser must fail the transaction/PENDING guard, got: ${reason && reason.message}`,
    );
    const winnerDecision = fulfilled[0].value.status;
    const finalDoc = await adminDb.collection("holiday_requests").doc(REQ2).get();
    assert.equal(finalDoc.data().status, winnerDecision);
    assert.equal(finalDoc.data().decidedBy, fx.principalUid);
  });
});
