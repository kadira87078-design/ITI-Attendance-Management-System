/**
 * Unit tests for utils/auditLogger.ts.
 * Verifies audit entries are written with the right shape and that
 * sensitive fields are never persisted.
 */

jest.mock("../src/utils/admin", () => ({
  adminDb: {
    collection: jest.fn(),
  },
}), { virtual: true });

import { logAudit, AuditAction } from "../src/utils/auditLogger";
import { adminDb } from "../src/utils/admin";
import { FieldValue } from "firebase-admin/firestore";

const mockedDb = adminDb as unknown as { collection: jest.Mock };

describe("logAudit", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedDb.collection.mockReturnValue({
      add: jest.fn(async () => ({ id: "audit-1" })),
    });
  });

  it("writes an audit entry with actor, target, action and timestamp", async () => {
    await logAudit({
      actorUid: "admin-1",
      targetUid: "target-1",
      action: AuditAction.ROLE_ASSIGNED,
      details: { previousRole: "STUDENT", newRole: "TEACHER" },
    });

    expect(mockedDb.collection).toHaveBeenCalledWith("audit_logs");
    const [entry] = mockedDb.collection("audit_logs").add.mock.calls[0];
    expect(entry.actorUid).toBe("admin-1");
    expect(entry.targetUid).toBe("target-1");
    expect(entry.action).toBe("ROLE_ASSIGNED");
    expect(entry.createdAt).toBe(FieldValue.serverTimestamp());
  });

  it("omits targetUid when not applicable", async () => {
    await logAudit({
      actorUid: "device:dev1",
      action: AuditAction.DEVICE_AUTHENTICATED,
      details: { result: "SUCCESS" },
    });
    const [entry] = mockedDb.collection("audit_logs").add.mock.calls[0];
    expect(entry.targetUid).toBeNull();
  });

  it("sanitizes sensitive fields from details", async () => {
    await logAudit({
      actorUid: "admin-1",
      action: AuditAction.USER_CREATED,
      details: {
        email: "new@iti.edu",
        role: "STUDENT",
        password: "secret123",
        resetToken: "token-xyz",
      },
    });
    const [entry] = mockedDb.collection("audit_logs").add.mock.calls[0];
    expect(entry.details?.password).toBeUndefined();
    expect(entry.details?.resetToken).toBeUndefined();
    expect(entry.details?.email).toBe("new@iti.edu");
    expect(entry.details?.role).toBe("STUDENT");
  });

  it("stores no details when none are provided", async () => {
    await logAudit({ actorUid: "admin-1", action: AuditAction.USER_CREATED });
    const [entry] = mockedDb.collection("audit_logs").add.mock.calls[0];
    expect(entry.details).toBeUndefined();
  });
});
