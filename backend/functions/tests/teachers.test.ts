/** 
 * Unit tests for Teacher Cloud Functions. 
 * Firebase Admin SDK is mocked; no production services are used. 
 */

jest.mock("../src/utils/admin", () => ({
  adminAuth: {
    getUser: jest.fn(),
    updateUser: jest.fn(),
    createUser: jest.fn(),
    deleteUser: jest.fn(),
  },
  adminDb: {
    collection: jest.fn(),
  },
}), { virtual: true });

import { adminAuth, adminDb } from "../src/utils/admin";
import { getCallerUser, requirePrincipal } from "../src/utils/authz";
import {
  createTeacher,
  listTeachers,
  updateTeacher,
  softDeleteTeacher,
} from "../src/teachers";

const mockedAuth = adminAuth as unknown as {
  getUser: jest.Mock;
  updateUser: jest.Mock;
  createUser: jest.Mock;
  deleteUser: jest.Mock;
};
const mockedDb = adminDb as unknown as { collection: jest.Mock };

const auditLogAddMock = jest.fn(async () => ({ id: "audit-1" }));
let teachersDocGetMock: jest.Mock;
let teachersDocRefMock: {
  get: jest.Mock;
  set: jest.Mock;
};

function mockPrincipalCaller() {
  mockedAuth.getUser.mockResolvedValue({
    uid: "principal-1",
    email: "principal@iti.edu",
    customClaims: { role: "PRINCIPAL" },
  } as any);

  teachersDocGetMock = jest.fn().mockResolvedValue({
    exists: true,
    id: "teacher-1",
    data: () => ({
      uid: "teacher-1",
      name: "Test Teacher",
      email: "teacher@iti.edu",
      tradeId: "TRADE1",
      batchId: "BATCH1",
      status: "ACTIVE",
      createdAt: new Date(),
    }),
  });

  teachersDocRefMock = {
    get: jest.fn().mockResolvedValue({
      exists: true,
      id: "teacher-1",
      data: () => ({
        uid: "teacher-1",
        name: "Test Teacher",
        email: "teacher@iti.edu",
        tradeId: "TRADE1",
        batchId: "BATCH1",
        status: "ACTIVE",
        createdAt: new Date(),
      }),
    }),
    set: jest.fn().mockResolvedValue(undefined),
  };

  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "teachers") {
      return {
        doc: jest.fn((id: string) => teachersDocRefMock),
        get: teachersDocGetMock,
      };
    }
    if (path === "trades") {
      return {
        doc: jest.fn((id: string) => ({
          get: jest.fn(async () => ({
            exists: true,
            data: () => ({
              id: "TRADE1",
              code: "T1",
              name: "Trade 1",
              fullName: "Trade One",
              level: "Level 1",
              capacity: 30,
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
    if (path === "batches") {
      return {
        doc: jest.fn((id: string) => ({
          get: jest.fn(async () => ({
            exists: true,
            data: () => ({
              id: "BATCH1",
              name: "Batch 1",
              tradeId: "TRADE1",
              academicYear: "2024",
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
    if (path === "users") {
      return {
        doc: jest.fn(),
        get: jest.fn(),
      };
    }
    return { doc: jest.fn(), get: jest.fn() };
  });
}

function requestWith(data: any, authUid: string | null = "principal-1") {
  return { auth: authUid == null ? null : { uid: authUid }, data } as any;
}

beforeEach(() => {
  jest.clearAllMocks();
  teachersDocRefMock.set.mockClear();
});

describe("Teachers - Cloud Functions", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("createTeacher", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        createTeacher.run(requestWith({ }))
      ).rejects.toThrow("Authentication required.");
    });

    it("rejects non-principal callers", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "t@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      await expect(
        createTeacher.run(requestWith({ }))
      ).rejects.toThrow("Insufficient permissions");
    });

    it "creates teacher successfully with PRINCIPAL", async () => {
      mockPrincipalCaller();
      const result = await createTeacher.run(
        requestWith({
          teacherUid: "teacher-1",
          tradeId: "TRADE1",
          batchId: "BATCH1",
        })
      );
      expect(result.uid).toBe("teacher-1");
      expect(result.tradeId).toBe("TRADE1");
    });

    it "rejects missing teacherUid", async () => {
      await expect(
        createTeacher.run(requestWith({ }))
      ).rejects.toThrow("Teacher UID is required.");
    });
  });

  describe("listTeachers", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        listTeachers.run(requestWith({ }))
      ).rejects.toThrow("Authentication required.");
    });

    it "allows PRINCIPAL to see all teachers", async () => {
      const result = await listTeachers.run(requestWith({ }));
      expect(result.teachers).toBeDefined();
    });

    it "allows TEACHER to see teachers within scope", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "teacher@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      const result = await listTeachers.run(requestWith({ }));
      expect(result.teachers).toBeDefined();
    });

    it "blocks STUDENT from listing teachers", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "student-1",
        email: "student@iti.edu",
        customClaims: { role: "STUDENT" },
      } as any);
      await expect(
        listTeachers.run(requestWith({ }))
      ).rejects.toThrow("Students cannot list teachers.");
    });
  });

  describe("updateTeacher", () => {
    beforeEach(() => {
      teachersDocGetMock = jest.fn().mockResolvedValue({
        exists: true,
        id: "teacher-1",
        data: () => ({
          uid: "teacher-1",
          name: "Test Teacher",
          email: "teacher@iti.edu",
          tradeId: "TRADE1",
          batchId: "BATCH1",
          status: "ACTIVE",
          createdAt: new Date(),
        }),
      });
    });

    it "rejects unauthenticated requests", async () => {
      await expect(
        updateTeacher.run(requestWith({ teacherUid: "teacher-1" }, null))
      ).rejects.toThrow("Authentication required.");
    });

    it "allows PRINCIPAL to update teacher", async () => {
      const result = await updateTeacher.run(
        requestWith({
          teacherUid: "teacher-1",
          status: "INACTIVE",
        })
      );
      expect(result.uid).toBe("teacher-1");
      expect(result.status).toBe("INACTIVE");
    });

    it "allows owner teacher to update own record", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "teacher@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      const result = await updateTeacher.run(
        requestWith({
          teacherUid: "teacher-1",
          status: "INACTIVE",
        })
      );
      expect(result.uid).toBe("teacher-1");
    });

    it "blocks other teachers from updating different records", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-2",
        email: "teacher2@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      await expect(
        updateTeacher.run(requestWith({ teacherUid: "teacher-1", status: "INACTIVE" }, "teacher-2"))
      ).rejects.toThrow("Insufficient permissions");
    });

    it "validates status value", async () => {
      await expect(
        updateTeacher.run(
          requestWith({
            teacherUid: "teacher-1",
            status: "INVALID_STATUS",
          })
        )
      ).rejects.toThrow("Invalid status");
    });
  });

  describe("softDeleteTeacher", () => {
    beforeEach(() => {
      teachersDocGetMock = jest.fn().mockResolvedValue({
        exists: true,
        id: "teacher-1",
        data: () => ({
          uid: "teacher-1",
          name: "Test Teacher",
          email: "teacher@iti.edu",
          tradeId: "TRADE1",
          batchId: "BATCH1",
          status: "ACTIVE",
          createdAt: new Date(),
        }),
      });
    });

    it "rejects unauthenticated requests", async () => {
      await expect(
        softDeleteTeacher.run(requestWith({ teacherUid: "teacher-1" }, null))
      ).rejects.toThrow("Authentication required.");
    });

    it "allows PRINCIPAL to soft-delete teacher", async () => {
      mockPrincipalCaller();
      const result = await softDeleteTeacher.run(requestWith({ teacherUid: "teacher-1" }));
      expect(result.uid).toBe("teacher-1");
      expect(result.status).toBe("INACTIVE");
      expect(mockedAuth.updateUser).toHaveBeenCalledWith("teacher-1", { disabled: true });
    });

    it "disables Auth account on soft delete", async () => {
      mockPrincipalCaller();
      const result = await softDeleteTeacher.run(requestWith({ teacherUid: "teacher-1" }));
      expect(mockedAuth.updateUser).toHaveBeenCalledWith("teacher-1", { disabled: true });
    });
  });
});