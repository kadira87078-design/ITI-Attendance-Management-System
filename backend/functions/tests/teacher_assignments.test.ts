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

type DocData = Record<string, unknown>;

interface DbState {
  users: Record<string, DocData>;
  trades: Record<string, DocData>;
  batches: Record<string, DocData>;
  teachers: Record<string, DocData>;
  /** teacher_assignments, keyed by deterministic document id. */
  assignments: Record<string, DocData>;
  auditLogs: DocData[];
  /** Deterministic ids passed to `create`, mirroring Firestore write attempts. */
  assignmentCreates: string[];
}

let state: DbState;

const auditLogAddMock = jest.fn(async (entry: DocData) => {
  state.auditLogs.push(entry);
  return { id: `audit-${state.auditLogs.length}` };
});

function createState(): DbState {
  return {
    users: {
      "principal-1": { uid: "principal-1", role: "PRINCIPAL", status: "ACTIVE" },
      "teacher-1": { uid: "teacher-1", role: "TEACHER", status: "ACTIVE" },
    },
    trades: {
      TRADE1: {
        id: "TRADE1",
        code: "T1",
        name: "Trade 1",
        fullName: "Trade One",
        level: "Level 1",
        capacity: 30,
        status: "ACTIVE",
      },
    },
    batches: {
      BATCH1: {
        id: "BATCH1",
        name: "Batch 1",
        tradeId: "TRADE1",
        academicYear: "2024",
        status: "ACTIVE",
      },
    },
    teachers: {
      "teacher-1": { uid: "teacher-1", role: "TEACHER", tradeId: "", batchId: "" },
    },
    assignments: {},
    auditLogs: [],
    assignmentCreates: [],
  };
}

function snapshotOf(id: string, data: DocData | undefined) {
  return {
    exists: data !== undefined,
    id,
    data: () => (data === undefined ? undefined : { ...data }),
  };
}

function assignmentDoc(id: string) {
  return {
    id,
    async get() {
      return snapshotOf(id, state.assignments[id]);
    },
    async create(data: DocData) {
      state.assignmentCreates.push(id);
      if (state.assignments[id]) {
        // Mirrors Firestore's ALREADY_EXISTS semantics (gRPC code 6).
        throw Object.assign(new Error("already exists"), { code: 6 });
      }
      state.assignments[id] = { ...data };
      return { id };
    },
    async set(data: DocData) {
      state.assignments[id] = { ...data };
      return { id };
    },
    async update(data: DocData) {
      state.assignments[id] = { ...(state.assignments[id] ?? {}), ...data };
      return { id };
    },
    async delete() {
      delete state.assignments[id];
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
      const ids = Object.keys(state.assignments).filter((id) => {
        const data = state.assignments[id] ?? {};
        return filters.every(({ field, value }) => data[field] === value);
      });
      const docs = ids.map((id) => ({
        id,
        data: () => ({ ...state.assignments[id] }),
        ref: {
          delete: async () => {
            delete state.assignments[id];
          },
        },
      }));
      return {
        empty: docs.length === 0,
        size: docs.length,
        docs,
        forEach: (callback: (doc: (typeof docs)[number]) => void) => docs.forEach(callback),
      };
    },
  };
}

function collectionMock(path: string) {
  if (path === "users") {
    return {
      doc: jest.fn((id: string) => ({
        get: jest.fn(async () => snapshotOf(id, state.users[id])),
      })),
    };
  }

  if (path === "audit_logs") {
    return { add: auditLogAddMock };
  }

  if (path === "teacher_assignments") {
    return {
      doc: jest.fn((id: string) => assignmentDoc(id)),
      where: jest.fn((field: string, operator: string, value: unknown) =>
        assignmentQuery([]).where(field, operator, value),
      ),
      get: jest.fn(async () => assignmentQuery([]).get()),
    };
  }

  if (path === "trades" || path === "batches" || path === "teachers") {
    const store = state[path];
    return {
      doc: jest.fn((id: string) => ({
        id,
        get: jest.fn(async () => snapshotOf(id, store[id])),
        set: jest.fn(async (data: DocData) => {
          store[id] = { ...data };
          return { id };
        }),
        update: jest.fn(async (data: DocData) => {
          store[id] = { ...(store[id] ?? {}), ...data };
          return { id };
        }),
        delete: jest.fn(async () => {
          delete store[id];
          return { id };
        }),
      })),
      where: jest.fn(() => ({
        get: jest.fn(async () => ({
          empty: Object.keys(store).length === 0,
          size: Object.keys(store).length,
          docs: Object.keys(store).map((id) => ({
            id,
            data: () => ({ ...store[id] }),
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
}

/**
 * Installs the Firestore/Auth mock for the current test. The principal caller
 * and the target teacher both have ACTIVE `users` documents by default; tests
 * override individual records to exercise the failure paths.
 */
function installDbMock() {
  mockedDb.collection.mockImplementation((path: string) => collectionMock(path));
  mockedAuth.getUser.mockImplementation(async (uid: string) => {
    const profile = state.users[uid];
    return {
      uid,
      email: `${uid}@iti.edu`,
      customClaims: profile?.role ? { role: profile.role } : {},
    } as any;
  });
}

function requestWith(data: any, authUid: string | null = "principal-1") {
  return { auth: authUid == null ? null : { uid: authUid }, data } as any;
}

beforeEach(() => {
  jest.clearAllMocks();
  state = createState();
  installDbMock();
});

describe("Teacher Assignments - Cloud Functions", () => {
  describe("assignTeacherToTrade", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        assignTeacherToTrade.run(requestWith({ teacherUid: "teacher-1", tradeId: "TRADE1" }, null))
      ).rejects.toThrow("Authentication required.");

      expect(state.assignmentCreates).toHaveLength(0);
      expect(state.auditLogs).toHaveLength(0);
    });

    it("rejects non-principal callers", async () => {
      await expect(
        assignTeacherToTrade.run(
          requestWith({ teacherUid: "teacher-1", tradeId: "TRADE1" }, "teacher-1")
        )
      ).rejects.toThrow("Insufficient permissions");

      expect(state.assignmentCreates).toHaveLength(0);
      expect(state.auditLogs).toHaveLength(0);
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

      // Deterministic document id keeps the assignment idempotent/race-free.
      expect(state.assignmentCreates).toEqual(["trade_teacher-1_TRADE1"]);
      expect(state.assignments["trade_teacher-1_TRADE1"]).toMatchObject({
        teacherUid: "teacher-1",
        tradeId: "TRADE1",
        createdAt: expect.any(Date),
      });

      // Teacher profile is kept in sync with the assignment.
      expect(state.teachers["teacher-1"]).toMatchObject({ tradeId: "TRADE1" });

      expect(auditLogAddMock).toHaveBeenCalledTimes(1);
      expect(state.auditLogs).toHaveLength(1);
      expect(state.auditLogs[0]).toMatchObject({
        actorUid: "principal-1",
        targetUid: "teacher-1-TRADE1",
        action: "ROLE_ASSIGNED",
        details: {
          teacherUid: "teacher-1",
          tradeId: "TRADE1",
          assignedBy: "principal-1",
        },
      });
    });

    it("validates trade exists", async () => {
      delete state.trades.TRADE1;

      await expect(
        assignTeacherToTrade.run(requestWith({ teacherUid: "teacher-1", tradeId: "TRADE1" }))
      ).rejects.toThrow("Trade not found.");

      expect(state.assignmentCreates).toHaveLength(0);
      expect(state.auditLogs).toHaveLength(0);
      expect(state.teachers["teacher-1"].tradeId).toBe("");
    });

    it("rejects a duplicate assignment for the same trade", async () => {
      state.assignments["trade_teacher-1_TRADE1"] = {
        teacherUid: "teacher-1",
        tradeId: "TRADE1",
      };

      await expect(
        assignTeacherToTrade.run(requestWith({ teacherUid: "teacher-1", tradeId: "TRADE1" }))
      ).rejects.toThrow("This teacher is already assigned to this trade.");

      expect(state.assignmentCreates).toHaveLength(0);
      expect(state.auditLogs).toHaveLength(0);
    });
  });

  describe("assignTeacherToBatch", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        assignTeacherToBatch.run(requestWith({ teacherUid: "teacher-1", batchId: "BATCH1" }, null))
      ).rejects.toThrow("Authentication required.");

      expect(state.assignmentCreates).toHaveLength(0);
      expect(state.auditLogs).toHaveLength(0);
    });

    it("rejects non-principal callers", async () => {
      await expect(
        assignTeacherToBatch.run(
          requestWith({ teacherUid: "teacher-1", batchId: "BATCH1" }, "teacher-1")
        )
      ).rejects.toThrow("Insufficient permissions");

      expect(state.assignmentCreates).toHaveLength(0);
      expect(state.auditLogs).toHaveLength(0);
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

      expect(state.assignmentCreates).toEqual(["batch_teacher-1_BATCH1"]);
      expect(state.assignments["batch_teacher-1_BATCH1"]).toMatchObject({
        teacherUid: "teacher-1",
        batchId: "BATCH1",
        createdAt: expect.any(Date),
      });

      expect(state.teachers["teacher-1"]).toMatchObject({ batchId: "BATCH1" });

      expect(auditLogAddMock).toHaveBeenCalledTimes(1);
      expect(state.auditLogs).toHaveLength(1);
      expect(state.auditLogs[0]).toMatchObject({
        actorUid: "principal-1",
        targetUid: "teacher-1-BATCH1",
        action: "ROLE_ASSIGNED",
        details: {
          teacherUid: "teacher-1",
          batchId: "BATCH1",
          assignedBy: "principal-1",
        },
      });
    });

    it("validates batch exists", async () => {
      delete state.batches.BATCH1;

      await expect(
        assignTeacherToBatch.run(requestWith({ teacherUid: "teacher-1", batchId: "BATCH1" }))
      ).rejects.toThrow("Batch not found.");

      expect(state.assignmentCreates).toHaveLength(0);
      expect(state.auditLogs).toHaveLength(0);
      expect(state.teachers["teacher-1"].batchId).toBe("");
    });

    it("rejects a duplicate assignment for the same batch", async () => {
      state.assignments["batch_teacher-1_BATCH1"] = {
        teacherUid: "teacher-1",
        batchId: "BATCH1",
      };

      await expect(
        assignTeacherToBatch.run(requestWith({ teacherUid: "teacher-1", batchId: "BATCH1" }))
      ).rejects.toThrow("This teacher is already assigned to this batch.");

      expect(state.assignmentCreates).toHaveLength(0);
      expect(state.auditLogs).toHaveLength(0);
    });
  });

  describe("removeTeacherAssignment", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        removeTeacherAssignment.run(
          requestWith({ teacherUid: "teacher-1", tradeId: "TRADE1" }, null)
        )
      ).rejects.toThrow("Authentication required.");

      expect(state.auditLogs).toHaveLength(0);
    });

    it("rejects non-principal callers", async () => {
      await expect(
        removeTeacherAssignment.run(
          requestWith({ teacherUid: "teacher-1", tradeId: "TRADE1" }, "teacher-1")
        )
      ).rejects.toThrow("Insufficient permissions");

      expect(state.auditLogs).toHaveLength(0);
    });

    it("removes teacher assignment successfully", async () => {
      state.assignments["trade_teacher-1_TRADE1"] = {
        teacherUid: "teacher-1",
        tradeId: "TRADE1",
      };
      state.teachers["teacher-1"].tradeId = "TRADE1";

      const result = await removeTeacherAssignment.run(
        requestWith({ teacherUid: "teacher-1", tradeId: "TRADE1" })
      );

      expect(result).toEqual({
        success: true,
        message: "Teacher assignment(s) removed successfully.",
      });

      // Assignment document is deleted and the teacher profile is cleared.
      expect(state.assignments["trade_teacher-1_TRADE1"]).toBeUndefined();
      expect(state.teachers["teacher-1"].tradeId).toBe("");

      expect(auditLogAddMock).toHaveBeenCalledTimes(1);
      expect(state.auditLogs).toHaveLength(1);
      expect(state.auditLogs[0]).toMatchObject({
        actorUid: "principal-1",
        targetUid: "teacher-1-TRADE1",
        action: "ROLE_ASSIGNED",
        details: {
          teacherUid: "teacher-1",
          tradeId: "TRADE1",
          removedBy: "principal-1",
          action: "ASSIGNMENT_REMOVED",
        },
      });
    });

    it("removes a batch assignment and audits the removal", async () => {
      state.assignments["batch_teacher-1_BATCH1"] = {
        teacherUid: "teacher-1",
        batchId: "BATCH1",
      };
      state.teachers["teacher-1"].batchId = "BATCH1";

      const result = await removeTeacherAssignment.run(
        requestWith({ teacherUid: "teacher-1", batchId: "BATCH1" })
      );

      expect(result).toEqual({
        success: true,
        message: "Teacher assignment(s) removed successfully.",
      });

      expect(state.assignments["batch_teacher-1_BATCH1"]).toBeUndefined();
      expect(state.teachers["teacher-1"].batchId).toBe("");

      expect(state.auditLogs).toHaveLength(1);
      expect(state.auditLogs[0]).toMatchObject({
        targetUid: "teacher-1-BATCH1",
        details: {
          teacherUid: "teacher-1",
          batchId: "BATCH1",
          removedBy: "principal-1",
          action: "ASSIGNMENT_REMOVED",
        },
      });
    });

    it("requires a trade id or a batch id", async () => {
      await expect(
        removeTeacherAssignment.run(requestWith({ teacherUid: "teacher-1" }))
      ).rejects.toThrow("Either tradeId or batchId must be provided.");

      expect(state.auditLogs).toHaveLength(0);
    });
  });
});
