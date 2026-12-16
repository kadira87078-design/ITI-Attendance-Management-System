"use strict";

/**
 * Guards for the ADMIN surface removals: Database Live View, Audit Logs and
 * Student Addition Requests are no longer accessible to ADMIN (backend
 * authorization, not just UI hiding). PRINCIPAL retains Database/Audit and
 * approves student additions; TEACHER submits own; STUDENT unchanged.
 * All ADMIN/TEACHER denials below throw before any Firestore access.
 */

process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  getDatabaseOverview,
  listDatabaseRecords,
  listAuditLogs,
  listStudentAdditionRequests,
  approveStudentAdditionRequest,
  rejectStudentAdditionRequest,
  studentAdditionRequest,
  exportTradeCredentials,
} = require("../src/handlers");
const {
  requireAnyAuthenticated,
  requirePrincipal,
  requireAdmin,
  requireRole,
} = require("../src/authz");

const asUser = (role) => ({ uid: `u-${role.toLowerCase()}`, role, status: "ACTIVE" });
const ctxFor = (role, data = {}) => {
  const user = asUser(role);
  return {
    data,
    requireAnyAuthenticated: async () => requireAnyAuthenticated(user),
    requirePrincipal: async () => requirePrincipal(user),
    requireAdmin: async () => requireAdmin(user),
    requireRole: async (roles) => requireRole(user, roles),
  };
};

describe("Database + Audit Logs removed for every role (deny-all guards)", () => {
  it("PRINCIPAL is also denied database and audit endpoints", async () => {
    await assert.rejects(getDatabaseOverview(ctxFor("PRINCIPAL")), /Insufficient permissions/);
    await assert.rejects(
      listDatabaseRecords(ctxFor("PRINCIPAL", { collection: "students" })),
      /Insufficient permissions/,
    );
    await assert.rejects(listAuditLogs(ctxFor("PRINCIPAL")), /Insufficient permissions/);
  });
});

describe("credential exports: ADMIN and PRINCIPAL only (both kinds)", () => {
  it("TEACHER and STUDENT are denied before any data access", async () => {
    await assert.rejects(
      exportTradeCredentials(ctxFor("TEACHER", { kind: "teacher", tradeId: "FITS" })),
      /Insufficient permissions/,
    );
    await assert.rejects(
      exportTradeCredentials(ctxFor("STUDENT", { kind: "student", tradeId: "FITS" })),
      /Insufficient permissions/,
    );
  });

  it("ADMIN and PRINCIPAL pass the role gate (fail later on validation, no DB hit)", async () => {
    await assert.rejects(
      exportTradeCredentials(ctxFor("PRINCIPAL", { kind: "bogus", tradeId: "FITS" })),
      /kind must be/,
    );
    await assert.rejects(
      exportTradeCredentials(ctxFor("ADMIN", { kind: "teacher" })),
      /Trade ID is required/,
    );
    await assert.rejects(
      exportTradeCredentials(ctxFor("PRINCIPAL", { kind: "student" })),
      /Trade ID is required/,
    );
  });
});

describe("ADMIN denied: Database Live View + Audit Logs", () => {
  it("ADMIN is denied database overview and records", async () => {
    await assert.rejects(getDatabaseOverview(ctxFor("ADMIN")), /Insufficient permissions/);
    await assert.rejects(
      listDatabaseRecords(ctxFor("ADMIN", { collection: "students" })),
      /Insufficient permissions/,
    );
  });

  it("ADMIN is denied audit logs", async () => {
    await assert.rejects(listAuditLogs(ctxFor("ADMIN")), /Insufficient permissions/);
  });

  it("TEACHER/STUDENT remain denied database and audit", async () => {
    await assert.rejects(getDatabaseOverview(ctxFor("TEACHER")), /Insufficient permissions/);
    await assert.rejects(listAuditLogs(ctxFor("STUDENT")), /Insufficient permissions/);
  });
});

describe("ADMIN removed: student addition requests", () => {
  it("ADMIN cannot list student addition requests", async () => {
    await assert.rejects(
      listStudentAdditionRequests(ctxFor("ADMIN")),
      /administrators cannot list/,
    );
  });

  it("ADMIN cannot submit student addition requests (TEACHER-only)", async () => {
    await assert.rejects(
      studentAdditionRequest(ctxFor("ADMIN", { studentName: "X", studentRollNumber: "1" })),
      /Insufficient permissions/,
    );
    await assert.rejects(
      studentAdditionRequest(ctxFor("PRINCIPAL", { studentName: "X", studentRollNumber: "1" })),
      /Insufficient permissions/,
    );
  });

  it("ADMIN cannot approve or reject (PRINCIPAL approves)", async () => {
    await assert.rejects(
      approveStudentAdditionRequest(ctxFor("ADMIN", { requestId: "r1" })),
      /Insufficient permissions/,
    );
    await assert.rejects(
      rejectStudentAdditionRequest(ctxFor("ADMIN", { requestId: "r1" })),
      /Insufficient permissions/,
    );
    await assert.rejects(
      approveStudentAdditionRequest(ctxFor("TEACHER", { requestId: "r1" })),
      /Insufficient permissions/,
    );
  });
});
