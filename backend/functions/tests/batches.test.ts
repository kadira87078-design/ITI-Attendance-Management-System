/** 
 * Unit tests for Batch/Class Cloud Functions. 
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
  createBatch,
  listBatches,
  updateBatch,
} from "../src/classes";

const mockedAuth = adminAuth as unknown as {
  getUser: jest.Mock;
  updateUser: jest.Mock;
  createUser: jest.Mock;
  deleteUser: jest.Mock;
};
const mockedDb = adminDb as unknown as { collection: jest.Mock };

const auditLogAddMock = jest.fn(async () => ({ id: "audit-1" }));
let batchesDocGetMock: jest.Mock;
let batchesDocRefMock: {
  get: jest.Mock;
  set: jest.Mock;
};

function mockPrincipalCaller() {
  mockedAuth.getUser.mockResolvedValue({
    uid: "principal-1",
    email: "principal@iti.edu",
    customClaims: { role: "PRINCIPAL" },
  } as any);

  batchesDocGetMock = jest.fn().mockResolvedValue({
    exists: true,
    id: "BATCH1",
    data: () => ({
      id: "BATCH1",
      name: "Batch One",
      tradeId: "TRADE1",
      academicYear: "2024",
      status: "ACTIVE",
    }),
  });

  batchesDocRefMock = {
    get: jest.fn().mockResolvedValue({
      exists: true,
      id: "BATCH1",
      data: () => ({
        id: "BATCH1",
        name: "Batch One",
        tradeId: "TRADE1",
        academicYear: "2024",
        status: "ACTIVE",
      }),
    }),
    set: jest.fn().mockResolvedValue(undefined),
  };

  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "batches") {
      return {
        doc: jest.fn((id: string) => batchesDocRefMock),
        get: batchesDocGetMock,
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
    if (path === "students") {
      return {
        doc: jest.fn(),
        get: jest.fn(),
        where: jest.fn().mockReturnValue(this),
      };
    }
    if (path === "teacher_assignments") {
      return {
        doc: jest.fn(),
        get: jest.fn(),
        where: jest.fn().mockReturnValue(this),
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
  batchesDocRefMock.set.mockClear();
});

describe("Batches - Cloud Functions", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("createBatch", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        createBatch.run(requestWith({ }))
      ).rejects.toThrow("Authentication required.");
    });

    it "rejects non-principal callers", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "t@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      await expect(
        createBatch.run(requestWith({ }))
      ).rejects.toThrow("Insufficient permissions");
    });

    it "creates batch successfully with PRINCIPAL", async () => {
      mockPrincipalCaller();
      const result = await createBatch.run(
        requestWith({
          batchId: "BATCH1",
          name: "Batch One",
          tradeId: "TRADE1",
          academicYear: "2024",
        })
      );
      expect(result.id).toBe("BATCH1");
      expect(result.name).toBe("Batch One");
    });

    it "rejects missing batchId", async () => {
      await expect(
        createBatch.run(requestWith({ }))
      ).rejects.toThrow("Batch ID is required.");
    });
  });

  describe("listBatches", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        listBatches.run(requestWith({ }))
      ).rejects.toThrow("Authentication required.");
    });

    it "allows PRINCIPAL to see all batches with trade filtering", async () => {
      const result = await listBatches.run(
        requestWith({ tradeId: "TRADE1" })
      );
      expect(result.batches).toBeDefined();
    });

    it "allows TEACHER to see batches within assigned trades", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "teacher@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      const result = await listBatches.run(
        requestWith({ tradeId: "TRADE1" })
      );
      expect(result.batches).toBeDefined();
    });

    it "blocks STUDENT from listing batches", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "student-1",
        email: "student@iti.edu",
        customClaims: { role: "STUDENT" },
      } as any);
      await expect(
        listBatches.run(requestWith({ }))
      ).rejects.toThrow("Students cannot list batches.");
    });
  });

  describe("updateBatch", () => {
    beforeEach(() => {
      batchesDocGetMock = jest.fn().mockResolvedValue({
        exists: true,
        id: "BATCH1",
        data: () => ({
          id: "BATCH1",
          name: "Batch One",
          tradeId: "TRADE1",
          academicYear: "2024",
          status: "ACTIVE",
        }),
      });
    });

    it "rejects unauthenticated requests", async () => {
      await expect(
        updateBatch.run(requestWith({ batchId: "BATCH1" }, null))
      ).rejects.toThrow("Authentication required.");
    });

    it "allows PRINCIPAL to update batch", async () => {
      const result = await updateBatch.run(
        requestWith({
          batchId: "BATCH1",
          name: "Updated Batch",
          status: "INACTIVE",
        })
      );
      expect(result.name).toBe("Updated Batch");
      expect(result.status).toBe("INACTIVE");
    });

    it "blocks non-PRINCIPAL from updating batches", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "teacher@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      await expect(
        updateBatch.run(requestWith({ batchId: "BATCH1" }))
      ).rejects.toThrow("Insufficient permissions");
    });

    it "validates status value", async () => {
      await expect(
        updateBatch.run(
          requestWith({
            batchId: "BATCH1",
            status: "INVALID",
          })
        )
      ).rejects.toThrow("Invalid status");
    });
  });
});