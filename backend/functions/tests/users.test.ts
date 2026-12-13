/** 
 * Unit tests for User Enable/Disable Cloud Function. 
 * Firebase Admin SDK is mocked; no production services are used. 
 */

jest.mock("../src/utils/admin", () => ({
  adminAuth: {
    getUser: jest.fn(),
    updateUser: jest.fn(),
    createUser: jest.fn(),
    deleteUser: jest.fn(),
    revokeRefreshTokens: jest.fn(),
  },
  adminDb: {
    collection: jest.fn(),
    batch: jest.fn(),
  },
}));

import { adminAuth, adminDb } from "../src/utils/admin";
import { getCallerUser, requirePrincipal } from "../src/utils/authz";
import { enableDisableUser } from "../src/users";

const mockedAuth = adminAuth as unknown as {
  getUser: jest.Mock;
  updateUser: jest.Mock;
  createUser: jest.Mock;
  deleteUser: jest.Mock;
};
const mockedDb = adminDb as unknown as { collection: jest.Mock; batch: jest.Mock };

const auditLogAddMock = jest.fn(async () => ({ id: "audit-1" }));

// Default collection mock implementation - always active
mockedDb.collection.mockImplementation((path: string) => {
  if (path === "users") {
    return {
      doc: jest.fn((id: string) => ({
        get: jest.fn(async () => ({
          exists: true,
          id,
          data: () => ({
            uid: id,
            role: "STUDENT",
            status: "ACTIVE",
          }),
        })),
      })),
      collection: jest.fn().mockReturnValue({
        get: jest.fn(async () => ({
          docs: [{ data: () => ({ }) }],
        })),
      }),
    };
  }
  if (path === "students") {
    return {
      doc: jest.fn((id: string) => ({
        get: jest.fn(async () => ({
          exists: true,
          id,
          data: () => ({
            uid: id,
            name: "Student",
            tradeId: "TRADE1",
            batchId: "BATCH1",
            status: "ACTIVE",
          }),
        })),
      })),
      collection: jest.fn().mockReturnValue({
        get: jest.fn(async () => ({
          docs: [{ data: () => ({ }) }],
        })),
      }),
    };
  }
  if (path === "teachers") {
    return {
      doc: jest.fn((id: string) => ({
        get: jest.fn(async () => ({
          exists: true,
          id,
          data: () => ({
            uid: id,
            name: "Teacher",
            tradeId: "TRADE1",
            batchId: "BATCH1",
            status: "ACTIVE",
          }),
        })),
      })),
      collection: jest.fn().mockReturnValue({
        get: jest.fn(async () => ({
          docs: [{ data: () => ({ }) }],
        })),
      }),
    };
  }
  if (path === "audit_logs") {
    return { add: auditLogAddMock };
  }
  return { doc: jest.fn(), get: jest.fn() };
});

function mockPrincipalCaller() {
  mockedAuth.getUser.mockResolvedValue({
    uid: "principal-1",
    email: "principal@iti.edu",
    customClaims: { role: "PRINCIPAL" },
  } as any);
}

function requestWith(data: any, authUid: string | null = "principal-1") {
  return { auth: authUid == null ? null : { uid: authUid }, data } as any;
}

beforeEach(() => {
  jest.clearAllMocks();
  // applyAccountStatus writes status updates through a Firestore batch.
  mockedDb.batch.mockImplementation(() => ({
    update: jest.fn(),
    set: jest.fn(),
    create: jest.fn(),
    commit: jest.fn(async () => undefined),
  }));
});

describe("User Enable/Disable - Cloud Functions", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("enableDisableUser", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        enableDisableUser.run(requestWith({ userUid: "student-1", enable: true }, null))
      ).rejects.toThrow("Authentication required.");
    });

    it("rejects non-principal callers", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "t@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      await expect(
        enableDisableUser.run(requestWith({ userUid: "student-1", enable: true }))
      ).rejects.toThrow("Insufficient permissions");
    });

    it("enables user account successfully", async () => {
      mockPrincipalCaller();
      const result = await enableDisableUser.run(
        requestWith({ userUid: "student-1", enable: true })
      );
      expect(result.status).toBe("ACTIVE");
    });

    it("disables user account successfully", async () => {
      mockPrincipalCaller();
      const result = await enableDisableUser.run(
        requestWith({ userUid: "student-1", enable: false })
      );
      expect(result.status).toBe("INACTIVE");
    });

    it("blocks STUDENT from enabling/disabling users", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "student-1",
        email: "student@iti.edu",
        customClaims: { role: "STUDENT" },
      } as any);
      await expect(
        enableDisableUser.run(requestWith({ userUid: "student-2", enable: true }))
      ).rejects.toThrow("Insufficient permissions");
    });

    it("validates user exists", async () => {
      mockPrincipalCaller();
      const result = await enableDisableUser.run(
        requestWith({ userUid: "student-1", enable: true })
      );
      expect(result.uid).toBe("student-1");
    });
  });
});