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
}));

import { adminAuth, adminDb } from "../src/utils/admin";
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

const auditLogAddMock = jest.fn(async (entry: Record<string, any>) => {
  return { id: `audit-${Date.now()}` };
});

// Global stores for role-specific collections (admins, principals, teachers, students)
const roleStores: Record<string, Map<string, Record<string, any>>> = {
  admins: new Map(),
  principals: new Map(),
  teachers: new Map(),
  students: new Map(),
};

type DocData = Record<string, unknown>;

interface Stores {
  teachers: Map<string, DocData>;
  trades: Map<string, DocData>;
  batches: Map<string, DocData>;
  assignments: Map<string, DocData>;
}

let stores: Stores;

function createState(): Stores {
  return {
    teachers: new Map([
      ["teacher-1", { uid: "teacher-1", role: "TEACHER", tradeId: "", batchId: "", status: "ACTIVE" }],
    ]),
    trades: new Map([
      ["TRADE1", {
        id: "TRADE1",
        code: "T1",
        name: "Trade 1",
        fullName: "Trade One",
        level: "Level 1",
        capacity: 30,
        status: "ACTIVE",
      }],
    ]),
    batches: new Map([
      ["BATCH1", {
        id: "BATCH1",
        name: "Batch 1",
        tradeId: "TRADE1",
        academicYear: "2024",
        status: "ACTIVE",
      }],
    ]),
    assignments: new Map(),
  };
}

function snapshotOf(id: string, data: DocData | undefined) {
  return {
    exists: data !== undefined,
    id,
    data: () => (data === undefined ? undefined : { ...data }),
    ref: {
      update: jest.fn(async (updateData: DocData) => {
        const current = stores.teachers.get(id) ?? {};
        stores.teachers.set(id, { ...current, ...updateData });
      }),
      delete: jest.fn(async () => {
        stores.teachers.delete(id);
      }),
    },
  };
}

function assignmentDoc(id: string) {
  return {
    id,
    async get() {
      return snapshotOf(id, stores.assignments.get(id));
    },
    async create(data: DocData) {
      if (stores.assignments.has(id)) {
        throw Object.assign(new Error("already exists"), { code: 6 });
      }
      stores.assignments.set(id, { ...data });
      return { id };
    },
    async set(data: DocData) {
      stores.assignments.set(id, { ...data });
      return { id };
    },
    async update(data: DocData) {
      stores.assignments.set(id, { ...(stores.assignments.get(id) ?? {}), ...data });
      return { id };
    },
    async delete() {
      stores.assignments.delete(id);
      return { id };
    },
  };
}

function assignmentQuery(filters: Array<{ field: string; value: unknown }>) {
  return {
    where(field: string, operator: string, value: unknown) {
      if (operator !== "==") {
        throw new Error(`Unsupported operator in test mock: ${operator}`);
      }
      return assignmentQuery([...filters, { field, value }]);
    },
    async get() {
      const ids = Array.from(stores.assignments.keys()).filter((id) => {
        const data = stores.assignments.get(id) ?? {};
        return filters.every(({ field, value }) => data[field] === value);
      });
      const docs = ids.map((id) => ({
        id,
        data: () => ({ ...stores.assignments.get(id) }),
        ref: {
          delete: async () => {
            stores.assignments.delete(id);
          },
        },
      }));
      return {
        empty: docs.length === 0,
        size: docs.length,
        docs,
        forEach: (callback: (doc: typeof docs[number]) => void) => docs.forEach(callback),
      };
    },
  };
}

function setCaller(uid: string, role: string, status: string = "ACTIVE") {
  mockedAuth.getUser.mockResolvedValue({
    uid,
    email: `${uid}@iti.edu`,
    customClaims: { role },
  } as any);
  
  const roleCollections: Record<string, string> = {
    ADMIN: "admins",
    PRINCIPAL: "principals",
    TEACHER: "teachers",
    STUDENT: "students",
  };
  const collectionName = roleCollections[role];
  if (collectionName) {
    roleStores[collectionName].set(uid, { uid, role, status, email: `${uid}@iti.edu` });
  }
}

function installDbMock() {
  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "audit_logs") {
      return { add: auditLogAddMock };
    }
    
    // Handle "teachers" collection FIRST - it serves BOTH as teacher records (with tradeId, batchId)
    // AND as role-specific profiles for TEACHER role
    if (path === "teachers") {
      const store = stores.teachers;
      return {
        doc: (id: string) => ({
          get: jest.fn(async () => {
            // Check role-specific store first (for getCallerUser)
            const roleData = roleStores.teachers.get(id);
            if (roleData) {
              return { id, exists: true, data: () => roleData };
            }
            // Fall back to teacher records
            const teacherData = store.get(id);
            return teacherData
              ? { id, exists: true, data: () => teacherData }
              : { id, exists: false, data: () => undefined };
          }),
          set: jest.fn(async (data: DocData) => {
            store.set(id, { ...data });
            return { id };
          }),
          update: jest.fn(async (data: DocData) => {
            const current = store.get(id) ?? {};
            store.set(id, { ...current, ...data });
            // Also update role-specific store if it exists
            if (roleStores.teachers.has(id)) {
              const roleData = roleStores.teachers.get(id)!;
              roleStores.teachers.set(id, { ...roleData, ...data });
            }
            return { id };
          }),
          delete: jest.fn(async () => {
            store.delete(id);
            return { id };
          }),
        }),
      };
    }
    
    // Handle other role-specific collections (admins, principals, students)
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
    
    if (path === "teacher_assignments") {
      return {
        doc: (id: string) => assignmentDoc(id),
        where: (field: string, operator: string, value: unknown) =>
          assignmentQuery([]).where(field, operator, value),
        get: jest.fn(async () => assignmentQuery([]).get()),
      };
    }
    
    if (path === "trades" || path === "batches") {
      const store = stores[path as keyof Stores];
      return {
        doc: (id: string) => ({
          id,
          get: jest.fn(async () => snapshotOf(id, store.get(id))),
          set: jest.fn(async (data: DocData) => {
            store.set(id, { ...data });
            return { id };
          }),
          update: jest.fn(async (data: DocData) => {
            store.set(id, { ...(store.get(id) ?? {}), ...data });
            return { id };
          }),
          delete: jest.fn(async () => {
            store.delete(id);
            return { id };
          }),
        }),
        where: jest.fn(() => ({
          get: jest.fn(async () => ({
            empty: store.size === 0,
            size: store.size,
            docs: Array.from(store.entries()).map(([id, data]) => ({
              id,
              data: () => ({ ...data }),
            })),
          })),
        })),
      };
    }
    
    return {
      doc: jest.fn((id: string) => ({
        id,
        get: jest.fn(async () => snapshotOf(id, undefined)),
      })),
      where: jest.fn(() => ({ get: jest.fn(async () => ({ empty: true, docs: [] })) })),
    };
  });
  
  mockedAuth.getUser.mockImplementation(async (uid: string) => {
    // Check role-specific stores for the user
    for (const [role, store] of Object.entries(roleStores)) {
      const data = store.get(uid);
      if (data) {
        return {
          uid,
          email: data.email,
          customClaims: { role: data.role },
        } as any;
      }
    }
    // Fallback
    return {
      uid,
      email: `${uid}@iti.edu`,
      customClaims: {},
    } as any;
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
  
  stores = createState();
  installDbMock();
  setCaller("admin-1", "ADMIN");
});

describe("Teacher Assignments - Cloud Functions", () => {
  describe("assignTeacherToTrade", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        assignTeacherToTrade.run(requestWith({ teacherUid: "teacher-1", tradeId: "TRADE1" }, null))
      ).rejects.toThrow("Authentication required.");

      expect(stores.assignments.size).toBe(0);
      expect(auditLogAddMock).toHaveBeenCalledTimes(0);
    });

    it("rejects non-principal callers", async () => {
      setCaller("teacher-1", "TEACHER");
      await expect(
        assignTeacherToTrade.run(
          requestWith({ teacherUid: "teacher-1", tradeId: "TRADE1" }, "teacher-1")
        )
      ).rejects.toThrow("Insufficient permissions");

      expect(stores.assignments.size).toBe(0);
      expect(auditLogAddMock).toHaveBeenCalledTimes(0);
    });

    it("assigns teacher to trade successfully", async () => {
      const result = await assignTeacherToTrade.run(
        requestWith({ teacherUid: "teacher-1", tradeId: "TRADE1" })
      );

      expect(result).toEqual({
        tradeId: "TRADE1",
        teacherUid: "teacher-1",
        notice: "Teacher assigned to trade successfully.",
      });

      expect(stores.assignments.has("trade_teacher-1_TRADE1")).toBe(true);
      expect(stores.assignments.get("trade_teacher-1_TRADE1")).toMatchObject({
        teacherUid: "teacher-1",
        tradeId: "TRADE1",
        createdAt: expect.any(Date),
      });

      expect(stores.teachers.get("teacher-1")).toMatchObject({ tradeId: "TRADE1" });

      expect(auditLogAddMock).toHaveBeenCalledTimes(1);
    });

    it("validates trade exists", async () => {
      stores.trades.delete("TRADE1");

      await expect(
        assignTeacherToTrade.run(requestWith({ teacherUid: "teacher-1", tradeId: "TRADE1" }))
      ).rejects.toThrow("Trade not found.");

      expect(stores.assignments.size).toBe(0);
      expect(auditLogAddMock).toHaveBeenCalledTimes(0);
      expect(stores.teachers.get("teacher-1")?.tradeId).toBe("");
    });

    it("rejects a duplicate assignment for the same trade", async () => {
      stores.assignments.set("trade_teacher-1_TRADE1", {
        teacherUid: "teacher-1",
        tradeId: "TRADE1",
      });

      await expect(
        assignTeacherToTrade.run(requestWith({ teacherUid: "teacher-1", tradeId: "TRADE1" }))
      ).rejects.toThrow("This teacher is already assigned to this trade.");

      expect(stores.assignments.size).toBe(1);
      expect(auditLogAddMock).toHaveBeenCalledTimes(0);
    });
  });

  describe("assignTeacherToBatch", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        assignTeacherToBatch.run(requestWith({ teacherUid: "teacher-1", batchId: "BATCH1" }, null))
      ).rejects.toThrow("Authentication required.");

      expect(stores.assignments.size).toBe(0);
      expect(auditLogAddMock).toHaveBeenCalledTimes(0);
    });

    it("rejects non-principal callers", async () => {
      setCaller("teacher-1", "TEACHER");
      await expect(
        assignTeacherToBatch.run(
          requestWith({ teacherUid: "teacher-1", batchId: "BATCH1" }, "teacher-1")
        )
      ).rejects.toThrow("Insufficient permissions");

      expect(stores.assignments.size).toBe(0);
      expect(auditLogAddMock).toHaveBeenCalledTimes(0);
    });

    it("assigns teacher to batch successfully", async () => {
      const result = await assignTeacherToBatch.run(
        requestWith({ teacherUid: "teacher-1", batchId: "BATCH1" })
      );

      expect(result).toEqual({
        batchId: "BATCH1",
        teacherUid: "teacher-1",
        notice: "Teacher assigned to batch successfully.",
      });

      expect(stores.assignments.has("batch_teacher-1_BATCH1")).toBe(true);
      expect(stores.assignments.get("batch_teacher-1_BATCH1")).toMatchObject({
        teacherUid: "teacher-1",
        batchId: "BATCH1",
        createdAt: expect.any(Date),
      });

      expect(stores.teachers.get("teacher-1")).toMatchObject({ batchId: "BATCH1" });

      expect(auditLogAddMock).toHaveBeenCalledTimes(1);
    });

    it("validates batch exists", async () => {
      stores.batches.delete("BATCH1");

      await expect(
        assignTeacherToBatch.run(requestWith({ teacherUid: "teacher-1", batchId: "BATCH1" }))
      ).rejects.toThrow("Batch not found.");

      expect(stores.assignments.size).toBe(0);
      expect(auditLogAddMock).toHaveBeenCalledTimes(0);
      expect(stores.teachers.get("teacher-1")?.batchId).toBe("");
    });

    it("rejects a duplicate assignment for the same batch", async () => {
      stores.assignments.set("batch_teacher-1_BATCH1", {
        teacherUid: "teacher-1",
        batchId: "BATCH1",
      });

      await expect(
        assignTeacherToBatch.run(requestWith({ teacherUid: "teacher-1", batchId: "BATCH1" }))
      ).rejects.toThrow("This teacher is already assigned to this batch.");

      expect(stores.assignments.size).toBe(1);
      expect(auditLogAddMock).toHaveBeenCalledTimes(0);
    });
  });

  describe("removeTeacherAssignment", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        removeTeacherAssignment.run(
          requestWith({ teacherUid: "teacher-1", tradeId: "TRADE1" }, null)
        )
      ).rejects.toThrow("Authentication required.");

      expect(auditLogAddMock).toHaveBeenCalledTimes(0);
    });

    it("rejects non-principal callers", async () => {
      setCaller("teacher-1", "TEACHER");
      await expect(
        removeTeacherAssignment.run(
          requestWith({ teacherUid: "teacher-1", tradeId: "TRADE1" }, "teacher-1")
        )
      ).rejects.toThrow("Insufficient permissions");

      expect(auditLogAddMock).toHaveBeenCalledTimes(0);
    });

    it("removes teacher assignment successfully", async () => {
      stores.assignments.set("trade_teacher-1_TRADE1", {
        teacherUid: "teacher-1",
        tradeId: "TRADE1",
      });
      stores.teachers.set("teacher-1", { uid: "teacher-1", role: "TEACHER", tradeId: "TRADE1", batchId: "", status: "ACTIVE" });

      const result = await removeTeacherAssignment.run(
        requestWith({ teacherUid: "teacher-1", tradeId: "TRADE1" })
      );

      expect(result).toEqual({
        success: true,
        message: "Teacher assignment(s) removed successfully.",
      });

      expect(stores.assignments.has("trade_teacher-1_TRADE1")).toBe(false);
      expect(stores.teachers.get("teacher-1")?.tradeId).toBe("");

      expect(auditLogAddMock).toHaveBeenCalledTimes(1);
    });

    it("removes a batch assignment and audits the removal", async () => {
      stores.assignments.set("batch_teacher-1_BATCH1", {
        teacherUid: "teacher-1",
        batchId: "BATCH1",
      });
      stores.teachers.set("teacher-1", { uid: "teacher-1", role: "TEACHER", tradeId: "", batchId: "BATCH1", status: "ACTIVE" });

      const result = await removeTeacherAssignment.run(
        requestWith({ teacherUid: "teacher-1", batchId: "BATCH1" })
      );

      expect(result).toEqual({
        success: true,
        message: "Teacher assignment(s) removed successfully.",
      });

      expect(stores.assignments.has("batch_teacher-1_BATCH1")).toBe(false);
      expect(stores.teachers.get("teacher-1")?.batchId).toBe("");

      expect(auditLogAddMock).toHaveBeenCalledTimes(1);
    });

    it("requires a trade id or a batch id", async () => {
      await expect(
        removeTeacherAssignment.run(requestWith({ teacherUid: "teacher-1" }))
      ).rejects.toThrow("Either tradeId or batchId must be provided.");

      expect(auditLogAddMock).toHaveBeenCalledTimes(0);
    });
  });
});