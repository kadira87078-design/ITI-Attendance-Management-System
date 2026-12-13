/**
 * Unit tests for Batch/Class Cloud Functions.
 * Firebase Admin SDK is mocked; no production services are used.
 */
jest.mock(
  "../src/utils/admin",
  () => ({
    adminAuth: {
      getUser: jest.fn(),
      updateUser: jest.fn(),
      createUser: jest.fn(),
      deleteUser: jest.fn(),
    },
    adminDb: { collection: jest.fn() },
  }),
);
import { adminAuth, adminDb } from "../src/utils/admin";
import { createBatch, listBatches, updateBatch } from "../src/classes";

const mockedAuth = adminAuth as unknown as {
  getUser: jest.Mock;
  updateUser: jest.Mock;
  createUser: jest.Mock;
  deleteUser: jest.Mock;
};
const mockedDb = adminDb as unknown as { collection: jest.Mock };
const auditLogAddMock = jest.fn(async () => ({ id: "audit-1" }));

const SEED_BATCH_ID = "BATCH1";

let batchesDocGetMock: jest.Mock;
let batchesDocRefMock: {
  get: jest.Mock;
  set: jest.Mock;
  create: jest.Mock;
  update: jest.Mock;
};
// In-memory Firestore documents for the `batches` collection.
let batchStore: Map<string, Record<string, unknown>>;

interface MockDocSnapshot {
  exists: boolean;
  id: string;
  data: () => Record<string, unknown>;
}

function querySnapshot(
  entries: Array<[string, Record<string, unknown>]>,
): {
  docs: MockDocSnapshot[];
  empty: boolean;
  size: number;
  forEach: (callback: (doc: MockDocSnapshot) => void) => void;
} {
  const docs = entries.map(([id, data]) => ({
    exists: true as const,
    id,
    data: () => data,
  }));
  return {
    docs,
    empty: docs.length === 0,
    size: docs.length,
    forEach: (callback) => {
      docs.forEach(callback);
    },
  };
}

function seedBatchData(): Record<string, unknown> {
  return {
    name: "Batch One",
    tradeId: "TRADE1",
    academicYear: "2024",
    status: "ACTIVE",
  };
}

function makeBatchDocRef(id: string) {
  return {
    get: jest.fn(async () => ({
      exists: batchStore.has(id),
      id,
      data: () => batchStore.get(id) ?? {},
    })),
    set: jest.fn(async (data: Record<string, unknown>) => {
      batchStore.set(id, { ...data });
    }),
    // `create` is atomic: an existing document is rejected with Firestore's
    // ALREADY_EXISTS gRPC code 6.
    create: jest.fn(async (data: Record<string, unknown>) => {
      if (batchStore.has(id)) {
        const error = new Error(`Document ${id} already exists.`) as Error & {
          code: number;
        };
        error.code = 6;
        throw error;
      }
      batchStore.set(id, { ...data });
    }),
    update: jest.fn(async (data: Record<string, unknown>) => {
      const current = batchStore.get(id);
      if (!current) {
        throw new Error(`Document ${id} does not exist.`);
      }
      batchStore.set(id, { ...current, ...data });
    }),
  };
}

interface BatchFilter {
  field: unknown;
  operator: string;
  value: unknown;
}

interface MockBatchesQuery {
  where: (field: unknown, operator: string, value: unknown) => MockBatchesQuery;
  get: jest.Mock;
}

function matchingBatchEntries(
  filters: BatchFilter[],
): Array<[string, Record<string, unknown>]> {
  return Array.from(batchStore.entries()).filter(([id, data]) =>
    filters.every(({ field, operator, value }) => {
      // FieldPath.documentId() is not a string; treat it as the document ID.
      const actual = typeof field === "string" ? data[field] : id;
      if (operator === "==") {
        return actual === value;
      }
      if (operator === "in") {
        return Array.isArray(value) && value.includes(actual);
      }
      throw new Error(`Unsupported query operator in test mock: ${operator}`);
    }),
  );
}

function makeBatchesQuery(): MockBatchesQuery {
  const filters: BatchFilter[] = [];
  const query: MockBatchesQuery = {
    where: (field, operator, value) => {
      filters.push({ field, operator, value });
      return query;
    },
    get: jest.fn(async () => querySnapshot(matchingBatchEntries(filters))),
  };
  return query;
}

function mockPrincipalCaller() {
  mockedAuth.getUser.mockResolvedValue({
    uid: "principal-1",
    email: "principal@iti.edu",
    customClaims: { role: "PRINCIPAL" },
  } as any);
  batchStore = new Map([[SEED_BATCH_ID, seedBatchData()]]);
  batchesDocGetMock = jest.fn(async () =>
    querySnapshot(Array.from(batchStore.entries())),
  );
  batchesDocRefMock = makeBatchDocRef(SEED_BATCH_ID);
  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "batches") {
      return {
        doc: jest.fn((id: string) => makeBatchDocRef(id)),
        get: batchesDocGetMock,
        where: jest.fn(
          (field: unknown, operator: string, value: unknown) =>
            makeBatchesQuery().where(field, operator, value),
        ),
      };
    }
    if (path === "trades") {
      return {
        doc: jest.fn((id: string) => ({
          get: jest.fn(async () => ({
            exists: true,
            id,
            data: () => ({
              id,
              code: "T1",
              name: "Trade 1",
              fullName: "Trade One",
              level: "Level 1",
              capacity: 30,
              status: "ACTIVE",
            }),
          })),
        })),
        collection: jest
          .fn()
          .mockReturnValue({
            get: jest.fn(async () => ({ docs: [{ data: () => ({}) }] })),
          }),
      };
    }
    if (path === "students") {
      return {
        doc: jest.fn(),
        get: jest.fn(),
        where: jest.fn().mockReturnThis(),
      };
    }
    if (path === "teacher_assignments") {
      return {
        doc: jest.fn(),
        where: jest.fn((field: string, operator: string, value: unknown) => ({
          get: jest.fn(async () =>
            // Scoping must only return assignments for the queried teacher.
            querySnapshot(
              field === "teacherUid" && operator === "=="
                ? [[`trade_${String(value)}_TRADE1`, {
                    teacherUid: value as string,
                    tradeId: "TRADE1",
                  }]]
                : [],
            ),
          ),
        })),
      };
    }
    if (path === "users") {
      return {
        doc: jest.fn((id: string) => ({
          get: jest.fn(async () => ({
            exists: true,
            id,
            data: () => ({ uid: id, role: "PRINCIPAL", status: "ACTIVE" }),
          })),
        })),
      };
    }
    if (path === "audit_logs") {
      return { add: auditLogAddMock };
    }
    return { doc: jest.fn(), get: jest.fn() };
  });
}

function requestWith(data: any, authUid: string | null = "principal-1") {
  return { auth: authUid == null ? null : { uid: authUid }, data } as any;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPrincipalCaller();
  batchesDocRefMock?.set.mockClear();
});

describe("Batches - Cloud Functions", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("createBatch", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(createBatch.run(requestWith({}, null))).rejects.toThrow(
        "Authentication required.",
      );
    });

    it("rejects non-principal callers", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "t@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);

      await expect(createBatch.run(requestWith({}))).rejects.toThrow(
        "Insufficient permissions",
      );
    });

    it("creates batch successfully with PRINCIPAL", async () => {
      mockPrincipalCaller();

      const result = await createBatch.run(
        requestWith({
          name: "Batch One",
          tradeId: "TRADE1",
          academicYear: "2024",
        }),
      );

      // The document ID is derived from the batch name by the current contract.
      expect(result.id).toBe("BATCH_ONE");
      expect(result.name).toBe("Batch One");
      expect(result.tradeId).toBe("TRADE1");
      expect(result.academicYear).toBe("2024");
      expect(result.status).toBe("ACTIVE");
      expect(batchStore.has("BATCH_ONE")).toBe(true);
      expect(auditLogAddMock).toHaveBeenCalledWith(
        expect.objectContaining({ actorUid: "principal-1" }),
      );
    });

    it("rejects missing name", async () => {
      await expect(createBatch.run(requestWith({}))).rejects.toThrow(
        "Batch name is required.",
      );
    });
  });

  describe("listBatches", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(listBatches.run(requestWith({}, null))).rejects.toThrow(
        "Authentication required.",
      );
    });

    it("allows PRINCIPAL to see all batches with trade filtering", async () => {
      const result = await listBatches.run(requestWith({ tradeId: "TRADE1" }));

      expect(result.batches).toBeDefined();
      expect(result.batches.length).toBeGreaterThan(0);
      expect(result.batches.every((batch: any) => batch.tradeId === "TRADE1")).toBe(
        true,
      );
    });

    it("allows TEACHER to see batches within assigned trades", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "teacher@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);

      const result = await listBatches.run(requestWith({ tradeId: "TRADE1" }));

      expect(result.batches).toBeDefined();
      expect(result.batches.length).toBeGreaterThan(0);
      expect(result.batches.every((batch: any) => batch.tradeId === "TRADE1")).toBe(
        true,
      );
    });

    it("blocks STUDENT from listing batches", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "student-1",
        email: "student@iti.edu",
        customClaims: { role: "STUDENT" },
      } as any);

      await expect(listBatches.run(requestWith({}))).rejects.toThrow(
        "Students cannot list batches.",
      );
    });
  });

  describe("updateBatch", () => {
    beforeEach(() => {
      batchStore.set(SEED_BATCH_ID, seedBatchData());
    });

    it("rejects unauthenticated requests", async () => {
      await expect(
        updateBatch.run(requestWith({ batchId: "BATCH1" }, null)),
      ).rejects.toThrow("Authentication required.");
    });

    it("allows PRINCIPAL to update batch", async () => {
      const result = await updateBatch.run(
        requestWith({
          batchId: "BATCH1",
          name: "Updated Batch",
          status: "INACTIVE",
        }),
      );

      expect(result.name).toBe("Updated Batch");
      expect(result.status).toBe("INACTIVE");
    });

    it("blocks non-PRINCIPAL from updating batches", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "teacher@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);

      await expect(
        updateBatch.run(requestWith({ batchId: "BATCH1" })),
      ).rejects.toThrow("Insufficient permissions");
    });

    it("validates status value", async () => {
      await expect(
        updateBatch.run(requestWith({ batchId: "BATCH1", status: "INVALID" })),
      ).rejects.toThrow("Invalid status");
    });
  });
});
