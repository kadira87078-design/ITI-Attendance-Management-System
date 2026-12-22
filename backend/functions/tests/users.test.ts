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
const roleStores: Record<string, Map<string, Record<string, any>>> = {
  admins: new Map([["admin-1", { uid: "admin-1", role: "ADMIN", status: "ACTIVE", email: "admin@iti.edu" }]]),
  principals: new Map(),
  teachers: new Map(),
  students: new Map(),
};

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
  // Handle role-specific collections (admins, principals, teachers, students)
  if (roleStores[path]) {
    const store = roleStores[path];
    return {
      doc: (id: string) => ({
        get: jest.fn(async () => {
          const data = store.get(id);
          return data
            ? { id, exists: true, data: () => data }
            : { id, exists: false, data: () => undefined };
        }),
      }),
    };
  }
  return { doc: jest.fn(), get: jest.fn() };
});

function mockAdminCaller() {
  mockedAuth.getUser.mockResolvedValue({
    uid: "admin-1",
    email: "admin@iti.edu",
    customClaims: { role: "ADMIN" },
  } as any);
  roleStores.admins.set("admin-1", { uid: "admin-1", role: "ADMIN", status: "ACTIVE", email: "admin@iti.edu" });
}

function mockPrincipalCaller() {
  mockedAuth.getUser.mockResolvedValue({
    uid: "principal-1",
    email: "principal@iti.edu",
    customClaims: { role: "PRINCIPAL" },
  } as any);
  roleStores.principals.set("principal-1", { uid: "principal-1", role: "PRINCIPAL", status: "ACTIVE", email: "principal@iti.edu" });
}

function mockTeacherCaller() {
  mockedAuth.getUser.mockResolvedValue({
    uid: "teacher-1",
    email: "teacher@iti.edu",
    customClaims: { role: "TEACHER" },
  } as any);
  roleStores.teachers.set("teacher-1", { uid: "teacher-1", role: "TEACHER", status: "ACTIVE", email: "teacher@iti.edu" });
}

function mockStudentCaller() {
  mockedAuth.getUser.mockResolvedValue({
    uid: "student-1",
    email: "student@iti.edu",
    customClaims: { role: "STUDENT" },
  } as any);
  roleStores.students.set("student-1", { uid: "student-1", role: "STUDENT", status: "ACTIVE", email: "student@iti.edu" });
}

function requestWith(data: any, authUid: string | null = "admin-1") {
  return { auth: authUid == null ? null : { uid: authUid }, data } as any;
}

beforeEach(() => {
  jest.clearAllMocks();
  // Clear role stores
  for (const key of Object.keys(roleStores)) {
    roleStores[key].clear();
  }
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
      mockTeacherCaller();
      await expect(
        enableDisableUser.run(requestWith({ userUid: "student-1", enable: true }))
      ).rejects.toThrow("Insufficient permissions");
    });

    it("enables user account successfully", async () => {
      mockAdminCaller();
      const result = await enableDisableUser.run(
        requestWith({ userUid: "student-1", enable: true })
      );
      expect(result.status).toBe("ACTIVE");
    });

    it("disables user account successfully", async () => {
      mockAdminCaller();
      const result = await enableDisableUser.run(
        requestWith({ userUid: "student-1", enable: false })
      );
      expect(result.status).toBe("INACTIVE");
    });

    it("blocks STUDENT from enabling/disabling users", async () => {
      mockStudentCaller();
      await expect(
        enableDisableUser.run(requestWith({ userUid: "student-2", enable: true }))
      ).rejects.toThrow("Insufficient permissions");
    });

    it("validates user exists", async () => {
      mockAdminCaller();
      const result = await enableDisableUser.run(
        requestWith({ userUid: "student-1", enable: true })
      );
      expect(result.uid).toBe("student-1");
    });
  });
});