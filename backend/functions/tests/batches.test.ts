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

// Global stores for role-specific collections (admins, principals, teachers, students)
const roleStores: Record<string, Map<string, Record<string, any>>> = {
  admins: new Map(),
  principals: new Map(),
  teachers: new Map(),
  students: new Map(),
};

// In-memory Firestore documents for the `batches` collection.
let batchStore: Map<string, Record<string, unknown>>;
let tradesStore: Map<string, Record<string, unknown>>;

function seedBatchData(): Record<string, unknown> {
  return {
    name: "Batch One",
    tradeId: "TRADE1",
    academicYear: "2024",
    status: "ACTIVE",
  };
}

function seedTradeData(): Record<string, unknown> {
  return {
    id: "TRADE1",
    code: "T1",
    name: "Trade 1",
    fullName: "Trade One",
    level: "Level 1",
    capacity: 30,
    status: "ACTIVE",
  };
}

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

function makeDocRef(store: Map<string, Record<string, unknown>>, id: string) {
  return {
    get: jest.fn(async () => ({
      exists: store.has(id),
      id,
      data: () => store.get(id) ?? {},
    })),
    set: jest.fn(async (data: Record<string, unknown>) => {
      store.set(id, { ...data });
    }),
    create: jest.fn(async (data: Record<string, unknown>) => {
      if (store.has(id)) {
        const error = new Error(`Document ${id} already exists.`) as Error & {
          code: number;
        };
        error.code = 6;
        throw error;
      }
      store.set(id, { ...data });
    }),
    update: jest.fn(async (data: Record<string, unknown>) => {
      const current = store.get(id);
      if (!current) {
        throw new Error(`Document ${id} does not exist.`);
      }
      store.set(id, { ...current, ...data });
    }),
    delete: jest.fn(async () => {
      store.delete(id);
    }),
  };
}

function makeCollection(store: Map<string, Record<string, unknown>>) {
  const query: Record<string, any> = {
    get: jest.fn(async () => querySnapshot(Array.from(store.entries()))),
  };
  query.where = jest.fn(() => query);
  query.doc = jest.fn((id: string) => makeDocRef(store, id));
  return query;
}

function setCaller(uid: string, role: string) {
  mockedAuth.getUser.mockResolvedValue({
    uid,
    email: `${uid}@iti.edu`,
    customClaims: { role },
  } as any);
  
  // Also seed the role-specific collection for getCallerUser to find
  const roleCollections: Record<string, string> = {
    ADMIN: "admins",
    PRINCIPAL: "principals",
    TEACHER: "teachers",
    STUDENT: "students",
  };
  const collectionName = roleCollections[role];
  if (collectionName) {
    roleStores[collectionName].set(uid, { uid, role, status: "ACTIVE", email: `${uid}@iti.edu` });
  }
}

function installDb() {
  mockedDb.collection.mockImplementation((path: string) => {
    // Handle role-specific collections (admins, principals, teachers, students) FIRST
    // because "students" collection is BOTH student records AND role-specific profiles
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
        where: (field: string, _op: string, value: any) => ({
          limit: () => ({
            get: jest.fn(async () => {
              const entries = Array.from(store.entries())
                .filter(([, data]) => data[field] === value);
              return querySnapshot(entries);
            }),
          }),
        }),
      };
    }
    if (path === "batches") {
      return makeCollection(batchStore);
    }
    if (path === "trades") {
      return makeCollection(tradesStore);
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
    if (path === "audit_logs") {
      return { add: auditLogAddMock };
    }
    return { doc: jest.fn(), get: jest.fn() };
  });
}

function requestWith(data: any, authUid: string | null = "admin-1") {
  return { auth: authUid == null ? null : { uid: authUid }, data } as any;
}

beforeEach(() => {
  jest.clearAllMocks();
  auditLogAddMock.mockClear();
  // Clear and seed role-specific collections
  for (const key of Object.keys(roleStores)) {
    roleStores[key].clear();
  }
  roleStores.admins.set("admin-1", { uid: "admin-1", role: "ADMIN", status: "ACTIVE", email: "admin@iti.edu" });
  roleStores.principals.set("principal-1", { uid: "principal-1", role: "PRINCIPAL", status: "ACTIVE", email: "principal@iti.edu" });
  roleStores.teachers.set("teacher-1", { uid: "teacher-1", role: "TEACHER", status: "ACTIVE", email: "teacher@iti.edu" });
  roleStores.students.set("student-1", { uid: "student-1", role: "STUDENT", status: "ACTIVE", email: "student@iti.edu" });
  
  batchStore = new Map([[SEED_BATCH_ID, seedBatchData()]]);
  tradesStore = new Map([["TRADE1", seedTradeData()]]);
  
  installDb();
  setCaller("admin-1", "ADMIN");
});

describe("Batches - Cloud Functions", () => {
  describe("createBatch", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(createBatch.run(requestWith({}, null))).rejects.toThrow(
        "Authentication required.",
      );
    });

    it("rejects non-principal callers", async () => {
      setCaller("teacher-1", "TEACHER");
      await expect(createBatch.run(requestWith({}, "teacher-1"))).rejects.toThrow(
        "Insufficient permissions",
      );
    });

    it("creates batch successfully with ADMIN", async () => {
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
        expect.objectContaining({ actorUid: "admin-1" }),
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
      setCaller("principal-1", "PRINCIPAL");
      const result = await listBatches.run(requestWith({ tradeId: "TRADE1" }, "principal-1"));

      expect(result.batches).toBeDefined();
      expect(result.batches.length).toBeGreaterThan(0);
      expect(result.batches.every((batch: any) => batch.tradeId === "TRADE1")).toBe(
        true,
      );
    });

    it("allows TEACHER to see batches within assigned trades", async () => {
      setCaller("teacher-1", "TEACHER");
      const result = await listBatches.run(requestWith({ tradeId: "TRADE1" }, "teacher-1"));

      expect(result.batches).toBeDefined();
      expect(result.batches.length).toBeGreaterThan(0);
      expect(result.batches.every((batch: any) => batch.tradeId === "TRADE1")).toBe(
        true,
      );
    });

    it("blocks STUDENT from listing batches", async () => {
      setCaller("student-1", "STUDENT");
      await expect(listBatches.run(requestWith({}, "student-1"))).rejects.toThrow(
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

    it("allows ADMIN to update batch", async () => {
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
      setCaller("teacher-1", "TEACHER");
      await expect(
        updateBatch.run(requestWith({ batchId: "BATCH1" }, "teacher-1")),
      ).rejects.toThrow("Insufficient permissions");
    });

    it("validates status value", async () => {
      await expect(
        updateBatch.run(requestWith({ batchId: "BATCH1", status: "INVALID" })),
      ).rejects.toThrow("Invalid status");
    });
  });
});