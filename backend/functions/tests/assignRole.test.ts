/**
 * Unit tests for auth/assignRole.ts (role assignment).
 * Firebase Admin SDK is mocked; no production services are used.
 */

jest.mock("../src/utils/admin", (() => ({
  adminAuth: {
    getUser: jest.fn(),
    setCustomUserClaims: jest.fn(),
  },
  adminDb: {
    collection: jest.fn(),
  },
})) as any, { virtual: true });

import { assignRole } from "../src/auth/assignRole";
import { adminAuth, adminDb } from "../src/utils/admin";

const mockedAuth = adminAuth as unknown as {
  getUser: jest.Mock;
  setCustomUserClaims: jest.Mock;
};
const mockedDb = adminDb as unknown as { collection: jest.Mock };

const auditLogAddMock = jest.fn(async () => ({ id: "audit-1" }));
const targetDocUpdateMock = jest.fn(async () => undefined);

function mockCallerPrincipal() {
  mockedAuth.getUser.mockImplementation((uid: string) =>
    Promise.resolve({
      uid,
      email: `${uid}@iti.edu`,
      customClaims: { role: uid === "principal-1" ? "PRINCIPAL" : "STUDENT" },
    } as any),
  );
  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "audit_logs") {
      return { add: auditLogAddMock };
    }
    return {
      doc: jest.fn((id: string) => ({
        get: jest.fn(async () => ({
          exists: true,
          id,
          data: () => ({ role: id === "principal-1" ? "PRINCIPAL" : "STUDENT", status: "ACTIVE" }),
          ref: {
            update: targetDocUpdateMock,
          },
        })),
      })),
    };
  });
}

function requestWith(data: any, authUid: string | null = "principal-1") {
  return { auth: authUid == null ? null : { uid: authUid }, data } as any;
}

describe("assignRole", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    auditLogAddMock.mockClear();
    targetDocUpdateMock.mockClear();
    mockCallerPrincipal();
  });

  it("rejects unauthenticated requests", async () => {
    await expect(
      assignRole.run(requestWith({ targetUid: "target-1", role: "TEACHER" }, null)),
    ).rejects.toThrow("Authentication required.");
  });

  it("rejects non-principal callers", async () => {
    mockedAuth.getUser.mockResolvedValue({
      uid: "teacher-1",
      email: "t@iti.edu",
      customClaims: { role: "TEACHER" },
    } as any);
    await expect(
      assignRole.run(requestWith({ targetUid: "target-1", role: "TEACHER" })),
    ).rejects.toThrow("Insufficient permissions");
  });

  it("rejects self role modification", async () => {
    await expect(
      assignRole.run(requestWith({ targetUid: "principal-1", role: "STUDENT" })),
    ).rejects.toThrow("your own role");
  });

  it("rejects invalid role values", async () => {
    await expect(
      assignRole.run(requestWith({ targetUid: "target-1", role: "GUEST" })),
    ).rejects.toThrow("Invalid role");
  });

  it("rejects missing target UID", async () => {
    await expect(
      assignRole.run(requestWith({ targetUid: "", role: "TEACHER" })),
    ).rejects.toThrow("Target user UID is required");
  });

  it("rejects a target user that does not exist in Authentication", async () => {
    mockedAuth.getUser.mockImplementation((uid: string) => {
      if (uid === "ghost") {
        return Promise.reject(
          Object.assign(new Error("not found"), { code: "auth/user-not-found" }),
        );
      }
      // Caller (principal-1) should have PRINCIPAL role
      if (uid === "principal-1") {
        return Promise.resolve({
          uid,
          email: `${uid}@iti.edu`,
          customClaims: { role: "PRINCIPAL" },
        } as any);
      }
      return Promise.resolve({
        uid,
        email: `${uid}@iti.edu`,
        customClaims: { role: "TEACHER" },
      } as any);
    });
    await expect(
      assignRole.run(requestWith({ targetUid: "ghost", role: "TEACHER" })),
    ).rejects.toThrow("does not exist");
  });

  it("rejects a target user without a Firestore profile", async () => {
    // Path-aware mock: the caller (principal-1) must have a Firestore users doc
    // for requirePrincipal to pass, while the target (target-1) doc is missing.
    mockedDb.collection.mockImplementation((path: string) => {
      if (path === "audit_logs") {
        return { add: auditLogAddMock };
      }
      if (path === "users") {
        return {
          doc: jest.fn((id: string) => ({
            get: jest.fn(async () => ({
              exists: id === "principal-1",
              id,
              data: () =>
                id === "principal-1" ? { role: "PRINCIPAL", status: "ACTIVE" } : {},
            })),
          })),
        };
      }
      return {
        doc: jest.fn(() => ({
          get: jest.fn(async () => ({ exists: false, data: () => ({}) })),
        })),
      };
    });
    await expect(
      assignRole.run(requestWith({ targetUid: "target-1", role: "TEACHER" })),
    ).rejects.toThrow("profile does not exist");
  });

  it("updates claims, synchronizes Firestore, audits, and returns previous role", async () => {
    const result = await assignRole.run(
      requestWith({ targetUid: "target-1", role: "TEACHER" }),
    );

    expect(mockedAuth.setCustomUserClaims).toHaveBeenCalledWith("target-1", {
      role: "TEACHER",
    });
    expect(targetDocUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({ role: "TEACHER" }),
    );
    expect(auditLogAddMock).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUid: "principal-1",
        targetUid: "target-1",
        action: "ROLE_ASSIGNED",
      }),
    );

    expect(result.uid).toBe("target-1");
    expect(result.role).toBe("TEACHER");
    expect(result.previousRole).toBe("STUDENT");
  });

  it("blocks assignment of PRINCIPAL role", async () => {
    await expect(
      assignRole.run(requestWith({ targetUid: "target-1", role: "PRINCIPAL" })),
    ).rejects.toThrow("Assigning the PRINCIPAL role is not allowed");
  });
});