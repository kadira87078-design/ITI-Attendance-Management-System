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
    setCustomUserClaims: jest.fn(),
  },
  adminDb: { collection: jest.fn(), batch: jest.fn() },
}));

import { adminAuth, adminDb } from "../src/utils/admin";
import { createTeacher, listTeachers, updateTeacher, softDeleteTeacher } from "../src/teachers";

const mockedAuth = adminAuth as unknown as {
  getUser: jest.Mock;
  updateUser: jest.Mock;
  createUser: jest.Mock;
  deleteUser: jest.Mock;
  setCustomUserClaims: jest.Mock;
};
const mockedDb = adminDb as unknown as {
  collection: jest.Mock;
  batch: jest.Mock;
};

const auditLogAddMock = jest.fn(async () => ({ id: "audit-1" }));
const batchCreateMock = jest.fn();
const batchCommitMock = jest.fn(async () => undefined);

interface Stores {
  teachers: Map<string, Record<string, any>>;
  users: Map<string, Record<string, any>>;
  trades: Map<string, Record<string, any>>;
  batches: Map<string, Record<string, any>>;
}

let stores: Stores;

function seedStores(): void {
  stores = {
    teachers: new Map([
      [
        "teacher-1",
        {
          uid: "teacher-1",
          name: "Test Teacher",
          email: "teacher@iti.edu",
          tradeId: "TRADE1",
          batchId: "BATCH1",
          status: "ACTIVE",
          createdAt: new Date(),
        },
      ],
    ]),
    users: new Map(),
    trades: new Map([
      [
        "TRADE1",
        {
          id: "TRADE1",
          code: "T1",
          name: "Trade 1",
          fullName: "Trade One",
          level: "Level 1",
          capacity: 30,
          status: "ACTIVE",
        },
      ],
    ]),
    batches: new Map([
      [
        "BATCH1",
        {
          id: "BATCH1",
          name: "Batch 1",
          tradeId: "TRADE1",
          academicYear: "2024",
          status: "ACTIVE",
        },
      ],
    ]),
  };
}

function snapshotFor(
  id: string,
  data: Record<string, any> | undefined,
): { exists: boolean; id: string; data: () => Record<string, any> | undefined } {
  return {
    exists: data !== undefined,
    id,
    data: () => (data === undefined ? undefined : { ...data }),
  };
}

function makeDocRef(store: Map<string, Record<string, any>>, id: string) {
  return {
    get: jest.fn(async () => snapshotFor(id, store.get(id))),
    set: jest.fn(async (data: Record<string, any>) => {
      store.set(id, { ...data });
    }),
    update: jest.fn(async (data: Record<string, any>) => {
      store.set(id, { ...(store.get(id) ?? {}), ...data });
    }),
    create: jest.fn(async (data: Record<string, any>) => {
      store.set(id, { ...data });
    }),
  };
}

function makeCollection(store: Map<string, Record<string, any>>) {
  const query: Record<string, any> = {
    get: jest.fn(async () => ({
      docs: Array.from(store.entries()).map(([id, data]) => snapshotFor(id, data)),
    })),
  };
  query.where = jest.fn(() => query);
  query.doc = jest.fn((id: string) => makeDocRef(store, id));
  return query;
}

function mockPrincipalCaller() {
  mockedAuth.getUser.mockResolvedValue({
    uid: "principal-1",
    email: "principal@iti.edu",
    customClaims: { role: "PRINCIPAL" },
  } as any);

  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "teachers") {
      return makeCollection(stores.teachers);
    }
    if (path === "trades") {
      return makeCollection(stores.trades);
    }
    if (path === "batches") {
      return makeCollection(stores.batches);
    }
    if (path === "audit_logs") {
      return { add: auditLogAddMock };
    }
    if (path === "users") {
      return {
        doc: jest.fn((id: string) => ({
          get: jest.fn(async () =>
            snapshotFor(id, {
              uid: id,
              role: "TEACHER",
              status: "ACTIVE",
              ...(stores.users.get(id) ?? {}),
            }),
          ),
        })),
        where: (field: string, _op: string, value: any) => {
          const query: any = {
            limit: () => query,
            get: jest.fn(async () => {
              const docs = Array.from(stores.users.entries())
                .filter(([, data]) => (data as any)[field] === value)
                .map(([id, data]) => snapshotFor(id, data));
              return { docs, empty: docs.length === 0, size: docs.length };
            }),
          };
          return query;
        },
      };
    }
    return {
      doc: jest.fn((id: string) => makeDocRef(new Map(), id)),
      where: jest.fn(),
      get: jest.fn(async () => ({ docs: [] })),
    };
  });

  mockedDb.batch.mockImplementation(() => ({
    create: batchCreateMock,
    set: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    commit: batchCommitMock,
  }));
}

function requestWith(data: any, authUid: string | null = "principal-1") {
  return { auth: authUid == null ? null : { uid: authUid }, data } as any;
}

beforeEach(() => {
  jest.clearAllMocks();
  seedStores();
  mockPrincipalCaller();
  mockedAuth.createUser.mockResolvedValue({
    uid: "teacher-new",
    email: "teacher.test.teacher@iti.edu",
    customClaims: {},
  });
  mockedAuth.setCustomUserClaims.mockResolvedValue(undefined);
  mockedAuth.updateUser.mockResolvedValue({});
  mockedAuth.deleteUser.mockResolvedValue(undefined);
});

describe("Teachers - Cloud Functions", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("createTeacher", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(createTeacher.run(requestWith({}, null))).rejects.toThrow(
        "Authentication required.",
      );
    });

    it("rejects non-principal callers", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "t@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      await expect(createTeacher.run(requestWith({}))).rejects.toThrow(
        "Insufficient permissions",
      );
    });

    it("creates teacher successfully with PRINCIPAL", async () => {
      const result = await createTeacher.run(
        requestWith({
          name: "Test Teacher",
          tradeId: "TRADE1",
          batchId: "BATCH1",
        }),
      );
      expect(result.uid).toBe("teacher-new");
      expect(result.status).toBe("ACTIVE");
      // Both profiles are provisioned in one atomic batch, including the
      // initial trade/batch assignment.
      expect(batchCreateMock).toHaveBeenCalledTimes(2);
      expect(batchCreateMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          uid: "teacher-new",
          name: "Test Teacher",
          tradeId: "TRADE1",
          batchId: "BATCH1",
          status: "ACTIVE",
        }),
      );
      expect(batchCreateMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          uid: "teacher-new",
          role: "TEACHER",
          status: "ACTIVE",
        }),
      );
      expect(batchCommitMock).toHaveBeenCalledTimes(1);
      expect(mockedAuth.setCustomUserClaims).toHaveBeenCalledWith("teacher-new", {
        role: "TEACHER",
      });
      expect(auditLogAddMock).toHaveBeenCalledWith(
        expect.objectContaining({
          actorUid: "principal-1",
          targetUid: "teacher-new",
          action: "USER_CREATED",
        }),
      );
    });

    it("rejects missing name", async () => {
      await expect(createTeacher.run(requestWith({}))).rejects.toThrow(
        "Name is required.",
      );
      expect(mockedAuth.createUser).not.toHaveBeenCalled();
    });
  });

  describe("listTeachers", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(listTeachers.run(requestWith({}, null))).rejects.toThrow(
        "Authentication required.",
      );
    });

    it("allows PRINCIPAL to see all teachers", async () => {
      const result = await listTeachers.run(requestWith({}));
      expect(result.teachers).toBeDefined();
      expect(result.teachers.map((teacher: any) => teacher.uid)).toEqual(["teacher-1"]);
    });

    it("allows TEACHER to see teachers within scope", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "teacher@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      const result = await listTeachers.run(requestWith({}, "teacher-1"));
      expect(result.teachers).toBeDefined();
      expect(result.teachers.map((teacher: any) => teacher.uid)).toEqual(["teacher-1"]);
    });

    it("blocks STUDENT from listing teachers", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "student-1",
        email: "student@iti.edu",
        customClaims: { role: "STUDENT" },
      } as any);
      await expect(listTeachers.run(requestWith({}))).rejects.toThrow(
        "Students cannot list teachers.",
      );
    });
  });

  describe("updateTeacher", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        updateTeacher.run(requestWith({ teacherUid: "teacher-1" }, null)),
      ).rejects.toThrow("Authentication required.");
    });

    it("allows PRINCIPAL to update teacher", async () => {
      const result = await updateTeacher.run(
        requestWith({ teacherUid: "teacher-1", status: "INACTIVE" }),
      );
      expect(result.uid).toBe("teacher-1");
      expect(result.status).toBe("INACTIVE");
      expect(stores.teachers.get("teacher-1")?.status).toBe("INACTIVE");
      expect(auditLogAddMock).toHaveBeenCalledWith(
        expect.objectContaining({
          actorUid: "principal-1",
          targetUid: "teacher-1",
          action: "USER_STATUS_CHANGED",
        }),
      );
    });

    it("blocks owner teacher because updates are PRINCIPAL-only", async () => {
      // NOTE: source docstring states "Only a PRINCIPAL may update teacher
      // details"; the ownership branch in updateTeacher is unreachable because
      // requirePrincipal() runs first. Assert the enforced boundary here and
      // report the dead branch as a source bug instead of weakening authz.
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "teacher@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      await expect(
        updateTeacher.run(
          requestWith({ teacherUid: "teacher-1", status: "INACTIVE" }),
        ),
      ).rejects.toThrow("Insufficient permissions");
      expect(stores.teachers.get("teacher-1")?.status).toBe("ACTIVE");
    });

    it("blocks other teachers from updating different records", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-2",
        email: "teacher2@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      await expect(
        updateTeacher.run(
          requestWith({ teacherUid: "teacher-1", status: "INACTIVE" }, "teacher-2"),
        ),
      ).rejects.toThrow("Insufficient permissions");
    });

    it("validates status value", async () => {
      await expect(
        updateTeacher.run(
          requestWith({ teacherUid: "teacher-1", status: "INVALID_STATUS" }),
        ),
      ).rejects.toThrow("Invalid status");
      expect(stores.teachers.get("teacher-1")?.status).toBe("ACTIVE");
    });
  });

  describe("softDeleteTeacher", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        softDeleteTeacher.run(requestWith({ teacherUid: "teacher-1" }, null)),
      ).rejects.toThrow("Authentication required.");
    });

    it("allows PRINCIPAL to soft-delete teacher", async () => {
      const result = await softDeleteTeacher.run(
        requestWith({ teacherUid: "teacher-1" }),
      );
      expect(result.uid).toBe("teacher-1");
      expect(result.status).toBe("INACTIVE");
      expect(stores.teachers.get("teacher-1")?.status).toBe("INACTIVE");
      expect(mockedAuth.updateUser).toHaveBeenCalledWith("teacher-1", {
        disabled: true,
      });
      expect(auditLogAddMock).toHaveBeenCalledWith(
        expect.objectContaining({
          actorUid: "principal-1",
          targetUid: "teacher-1",
          action: "USER_STATUS_CHANGED",
        }),
      );
    });

    it("disables Auth account on soft delete", async () => {
      await softDeleteTeacher.run(requestWith({ teacherUid: "teacher-1" }));
      expect(mockedAuth.updateUser).toHaveBeenCalledWith("teacher-1", {
        disabled: true,
      });
    });
  });
});
