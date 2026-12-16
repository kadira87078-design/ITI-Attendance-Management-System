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

describe("ADMIN removed: Database Live View + Audit Logs (PRINCIPAL-only)", () => {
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
