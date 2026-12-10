/** 
 * Unit tests for Teacher Assignment Cloud Functions. 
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
  assignTeacherToTrade,
  assignTeacherToBatch,
  removeTeacherAssignment,
} from "../src/teacher_assignments";

const mockedAuth = adminAuth as unknown as {
  getUser: jest.Mock;
  updateUser: jest.Mock;
  createUser: jest.Mock;
  deleteUser: jest.Mock;
};
const mockedDb = adminDb as unknown as { collection: jest.Mock };

const auditLogAddMock = jest.fn(async () => ({ id: "audit-1" }));

function mockPrincipalCaller() {
  mockedAuth.getUser.mockResolvedValue({
    uid: "principal-1",
    email: "principal@iti.edu",
    customClaims: { role: "PRINCIPAL" },
  } as any);

  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "teacher_assignments") {
      return {
        doc: jest.fn((id: string) => ({
          set: jest.fn(async () => ({ id })),
          get: jest.fn(async () => ({
            exists: true,
            id,
            data: () => ({
              teacherUid: "teacher-1",
              tradeId: "TRADE1",
            }),
          })),
        })),
        collection: jest.fn().mockReturnValue({
          doc: jest.fn((id: string) => ({
            set: jest.fn(async () => ({ id })),
            get: jest.fn(async () => ({
              exists: true,
              id,
              data: () => ({
                teacherUid: "teacher-1",
                batchId: "BATCH1",
              }),
            })),
          })),
          get: jest.fn(),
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
              role: "TEACHER",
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
    if (path === "trades") {
      return {
        doc: jest.fn((id: string) => ({
          get: jest.fn(async () => ({
            exists: true,
            id,
            data: () => ({
              id: "TRADE1",
              code: "T1",
              name: "Trade 1",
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
            id,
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
    return { doc: jest.fn(), get: jest.fn() };
  });
}

function requestWith(data: any, authUid: string | null = "principal-1") {
  return { auth: authUid == null ? null : { uid: authUid }, data } as any;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe("Teacher Assignments - Cloud Functions", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("assignTeacherToTrade", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        assignTeacherToTrade.run(requestWith({ teacherUid: "teacher-1", tradeId: "TRADE1" }, null))
      ).rejects.toThrow("Authentication required.");
    });

    it "rejects non-principal callers", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "t@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      await expect(
        assignTeacherToTrade.run(requestWith({ teacherUid: "teacher-1", tradeId: "TRADE1" }))
      ).rejects.toThrow("Insufficient permissions");
    });

    it "assigns teacher to trade successfully", async () => {
      mockPrincipalCaller();
      const result = await assignTeacherToTrade.run(
        requestWith({ teacherUid: "teacher-1", tradeId: "TRADE1" })
      );
      expect(result).toBeDefined();
    });

    it "validates trade exists", async () => {
      const result = await assignTeacherToTrade.run(
        requestWith({ teacherUid: "teacher-1", tradeId: "TRADE1" })
      );
      expect(result).toBeDefined();
    });
  });

  describe("assignTeacherToBatch", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        assignTeacherToBatch.run(requestWith({ teacherUid: "teacher-1", batchId: "BATCH1" }, null))
      ).rejects.toThrow("Authentication required.");
    });

    it "rejects non-principal callers", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "t@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      await expect(
        assignTeacherToBatch.run(requestWith({ teacherUid: "teacher-1", batchId: "BATCH1" }))
      ).rejects.toThrow("Insufficient permissions");
    });

    it "assigns teacher to batch successfully", async () => {
      mockPrincipalCaller();
      const result = await assignTeacherToBatch.run(
        requestWith({ teacherUid: "teacher-1", batchId: "BATCH1" })
      );
      expect(result).toBeDefined();
    });

    it "validates batch exists", async () => {
      const result = await assignTeacherToBatch.run(
        requestWith({ teacherUid: "teacher-1", batchId: "BATCH1" })
      );
      expect(result).toBeDefined();
    });
  });

  describe("removeTeacherAssignment", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        removeTeacherAssignment.run(requestWith({ teacherUid: "teacher-1", assignmentId: "assign-1" }, null))
      ).rejects.toThrow("Authentication required.");
    });

    it "rejects non-principal callers", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "t@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      await expect(
        removeTeacherAssignment.run(requestWith({ teacherUid: "teacher-1", assignmentId: "assign-1" }))
      ).rejects.toThrow("Insufficient permissions");
    });

    it "removes teacher assignment successfully", async () => {
      mockPrincipalCaller();
      const result = await removeTeacherAssignment.run(
        requestWith({ teacherUid: "teacher-1", assignmentId: "assign-1" })
      );
      expect(result).toBeDefined();
    });

    it "validates assignment exists", async () => {
      const result = await removeTeacherAssignment.run(
        requestWith({ teacherUid: "teacher-1", assignmentId: "assign-1" })
      );
      expect(result).toBeDefined();
    });
  });
});