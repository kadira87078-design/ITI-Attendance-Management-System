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
})) as any);

import { assignRole } from "../src/auth/assignRole";
import { adminAuth, adminDb } from "../src/utils/admin";

const mockedAuth = adminAuth as unknown as {
  getUser: jest.Mock;
  setCustomUserClaims: jest.Mock;
};
const mockedDb = adminDb as unknown as { collection: jest.Mock };

const auditLogAddMock = jest.fn(async () => ({ id: "audit-1" }));
const targetDocUpdateMock = jest.fn(async () => undefined);
const targetDocDeleteMock = jest.fn(async () => undefined);
const targetDocCreateMock = jest.fn(async () => undefined);

const roleCollections = ["admins", "principals", "teachers", "students"];

function createCollectionMock(docs: Map<string, { exists: boolean; data: Record<string, unknown> }>) {
  return {
    doc: jest.fn((id: string) => {
      const doc = docs.get(id) || { exists: false, data: {} };
      return {
        get: jest.fn(async () => ({
          exists: doc.exists,
          id,
          data: () => doc.data,
          ref: {
            update: targetDocUpdateMock,
            delete: targetDocDeleteMock,
          },
        })),
        create: targetDocCreateMock,
        delete: targetDocDeleteMock,
      };
    }),
  };
}

function setupMocks(callerUid: string, callerRole: string, callerStatus = "ACTIVE", targetExists = true, targetRole = "STUDENT") {
  const collectionsMap = new Map<string, Map<string, { exists: boolean; data: Record<string, unknown> }>>();
  for (const coll of roleCollections) {
    collectionsMap.set(coll, new Map());
  }
  // Add caller to their role collection
  collectionsMap.get(callerRole.toLowerCase() + "s")?.set(callerUid, {
    exists: true,
    data: { role: callerRole, status: callerStatus },
  });
  // Add default target
  if (targetExists) {
    collectionsMap.get(targetRole.toLowerCase() + "s")?.set("target-1", {
      exists: true,
      data: { role: targetRole, status: "ACTIVE" },
    });
  }

  mockedAuth.getUser.mockImplementation((uid: string) => {
    if (uid === callerUid) {
      return Promise.resolve({
        uid,
        email: `${uid}@iti.edu`,
        customClaims: { role: callerRole },
      } as any);
    }
    if (uid === "target-1") {
      return Promise.resolve({
        uid,
        email: "target-1@iti.edu",
        customClaims: { role: targetRole },
      } as any);
    }
    if (uid === "ghost") {
      return Promise.reject(
        Object.assign(new Error("not found"), { code: "auth/user-not-found" }),
      );
    }
    // Default fallback
    return Promise.resolve({
      uid,
      email: `${uid}@iti.edu`,
      customClaims: { role: "STUDENT" },
    } as any);
  });

  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "audit_logs") {
      return { add: auditLogAddMock };
    }
    if (roleCollections.includes(path)) {
      return createCollectionMock(collectionsMap.get(path)!);
    }
    return { doc: jest.fn(() => ({ get: jest.fn(async () => ({ exists: false, data: () => ({}) })) })) };
  });
}

function requestWith(data: any, authUid: string | null = "admin-1") {
  return { auth: authUid == null ? null : { uid: authUid }, data } as any;
}

describe("assignRole", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    auditLogAddMock.mockClear();
    targetDocUpdateMock.mockClear();
    targetDocDeleteMock.mockClear();
    targetDocCreateMock.mockClear();
    setupMocks("admin-1", "ADMIN");
  });

  it("rejects unauthenticated requests", async () => {
    await expect(
      assignRole.run(requestWith({ targetUid: "target-1", role: "TEACHER" }, null)),
    ).rejects.toThrow("Authentication required.");
  });

  it("rejects non-principal callers", async () => {
    setupMocks("teacher-1", "TEACHER");
    await expect(
      assignRole.run(requestWith({ targetUid: "target-1", role: "TEACHER" }, "teacher-1")),
    ).rejects.toThrow("Insufficient permissions");
  });

  it("rejects self role modification", async () => {
    await expect(
      assignRole.run(requestWith({ targetUid: "admin-1", role: "STUDENT" })),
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
    setupMocks("admin-1", "ADMIN", "ACTIVE", false);
    await expect(
      assignRole.run(requestWith({ targetUid: "ghost", role: "TEACHER" })),
    ).rejects.toThrow("does not exist");
  });

  it("rejects a target user without a Firestore profile", async () => {
    setupMocks("admin-1", "ADMIN", "ACTIVE", false);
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
    // Since role changes from STUDENT to TEACHER, it should delete from students and create in teachers
    expect(targetDocDeleteMock).toHaveBeenCalled();
    expect(targetDocCreateMock).toHaveBeenCalled();
    expect(auditLogAddMock).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUid: "admin-1",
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

  it("blocks ADMIN assignment for an ADMIN caller without modifying the target", async () => {
    await expect(
      assignRole.run(requestWith({ targetUid: "target-1", role: "ADMIN" })),
    ).rejects.toThrow("Assigning the ADMIN role is not allowed");
    expect(mockedAuth.setCustomUserClaims).not.toHaveBeenCalled();
    expect(targetDocUpdateMock).not.toHaveBeenCalled();
  });

  it.each([
    ["principal-1", "PRINCIPAL"],
    ["teacher-1", "TEACHER"],
    ["student-1", "STUDENT"],
  ])("rejects %s from assigning ADMIN", async (callerUid, callerRole) => {
    setupMocks(callerUid, callerRole);
    await expect(
      assignRole.run(requestWith({ targetUid: "target-1", role: "ADMIN" }, callerUid)),
    ).rejects.toThrow("Insufficient permissions");
    expect(mockedAuth.setCustomUserClaims).not.toHaveBeenCalled();
    expect(targetDocUpdateMock).not.toHaveBeenCalled();
  });

  it("does not modify an existing ADMIN account or claims", async () => {
    setupMocks("admin-1", "ADMIN", "ACTIVE", true, "ADMIN");
    await expect(
      assignRole.run(requestWith({ targetUid: "target-1", role: "ADMIN" })),
    ).rejects.toThrow("Assigning the ADMIN role is not allowed");
    expect(mockedAuth.setCustomUserClaims).not.toHaveBeenCalled();
    expect(targetDocUpdateMock).not.toHaveBeenCalled();
  });
});