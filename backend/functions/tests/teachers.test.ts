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
import { resolveTeacherLoginId } from "../src/teachers/createTeacher";

function mockAdminCaller() {
  mockedAuth.getUser.mockResolvedValue({
    uid: "admin-1",
    email: "admin@iti.edu",
    customClaims: { role: "ADMIN" },
  } as any);
}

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

    it("rejects non-admin callers", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "t@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      await expect(createTeacher.run(requestWith({}))).rejects.toThrow(
        "Insufficient permissions",
      );
    });

    it("rejects PRINCIPAL callers (ADMIN-only creation)", async () => {
      // mockPrincipalCaller (beforeEach) already resolves PRINCIPAL claims.
      await expect(
        createTeacher.run(requestWith({ name: "Nope", tradeId: "TRADE1", joiningYear: "2020" })),
      ).rejects.toThrow("Insufficient permissions");
      expect(mockedAuth.createUser).not.toHaveBeenCalled();
    });

    it("creates teacher successfully with ADMIN and TRADE@JOINING_YEAR login ID", async () => {
      mockAdminCaller();
      const result = await createTeacher.run(
        requestWith(
          {
            name: "Test Teacher",
            tradeId: "TRADE1",
            batchId: "BATCH1",
            joiningYear: "2020",
            email: "manual.teacher@example.edu",
          },
          "admin-1",
        ),
      );
      expect(result.uid).toBe("teacher-new");
      expect(result.status).toBe("ACTIVE");
      expect(result.loginId).toBe("TRADE1@2020");
      // Both profiles are provisioned in one atomic batch, including the
      // initial trade/batch assignment and the Login ID fields.
      expect(batchCreateMock).toHaveBeenCalledTimes(2);
      expect(batchCreateMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          uid: "teacher-new",
          name: "Test Teacher",
          tradeId: "TRADE1",
          batchId: "BATCH1",
          status: "ACTIVE",
          teacherId: null,
          joiningYear: 2020,
          loginId: "TRADE1@2020",
        }),
      );
      expect(batchCreateMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          uid: "teacher-new",
          role: "TEACHER",
          status: "ACTIVE",
          loginId: "TRADE1@2020",
        }),
      );
      expect(batchCommitMock).toHaveBeenCalledTimes(1);
      expect(mockedAuth.setCustomUserClaims).toHaveBeenCalledWith("teacher-new", {
        role: "TEACHER",
      });
      expect(auditLogAddMock).toHaveBeenCalledWith(
        expect.objectContaining({
          actorUid: "admin-1",
          targetUid: "teacher-new",
          action: "USER_CREATED",
        }),
      );
    });

    it("honors ADMIN-supplied credentials and derives year from joiningDate", async () => {
      mockAdminCaller();
      const result = await createTeacher.run(
        requestWith(
          {
            name: "Cred Teacher",
            teacherId: "T-99",
            tradeId: "trade1",
            joiningDate: "2019-05-01",
            email: "trade12019@lmit.edu",
            password: "teacher",
            confirmPassword: "teacher",
          },
          "admin-1",
        ),
      );
      expect(result.loginId).toBe("TRADE1@2019");
      expect(mockedAuth.createUser).toHaveBeenCalledWith(
        expect.objectContaining({
          email: "trade12019@lmit.edu",
          password: "teacher",
        }),
      );
      expect(batchCreateMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ teacherId: "T-99", joiningYear: 2019, loginId: "TRADE1@2019" }),
      );
    });

    it("rejects duplicate Login ID from users collection", async () => {
      mockAdminCaller();
      stores.users.set("existing-1", {
        uid: "existing-1",
        username: "someoneelse",
        loginId: "TRADE1@2020",
        role: "TEACHER",
        status: "ACTIVE",
      });
      await expect(
        createTeacher.run(
          requestWith({ name: "Dup", tradeId: "TRADE1", joiningYear: "2020" }, "admin-1"),
        ),
      ).rejects.toThrow("already exists");
      expect(mockedAuth.createUser).not.toHaveBeenCalled();
    });

    it("rejects duplicate Login ID via same trade + joining year teacher", async () => {
      mockAdminCaller();
      stores.teachers.set("teacher-9", {
        uid: "teacher-9",
        name: "Existing",
        tradeId: "TRADE1",
        joiningYear: 2020,
        status: "ACTIVE",
      });
      await expect(
        createTeacher.run(
          requestWith({ name: "Dup", tradeId: "TRADE1", joiningYear: 2020 }, "admin-1"),
        ),
      ).rejects.toThrow("already exists");
      expect(mockedAuth.createUser).not.toHaveBeenCalled();
    });

    it("rejects trade without joining year and malformed years", async () => {
      mockAdminCaller();
      await expect(
        createTeacher.run(requestWith({ name: "NoYear", tradeId: "TRADE1" }, "admin-1")),
      ).rejects.toThrow("Joining year is required");
      await expect(
        createTeacher.run(
          requestWith({ name: "BadYear", tradeId: "TRADE1", joiningYear: "20" }, "admin-1"),
        ),
      ).rejects.toThrow("4-digit year");
      expect(mockedAuth.createUser).not.toHaveBeenCalled();
    });

    it("resolveTeacherLoginId mirrors server format and validation", () => {
      expect(resolveTeacherLoginId({ tradeId: " electrical ", joiningYear: "2022" }).loginId).toBe(
        "ELECTRICAL@2022",
      );
      expect(resolveTeacherLoginId({ tradeId: "FITTER", joiningDate: "2024-01-15" }).loginId).toBe(
        "FITTER@2024",
      );
      expect(resolveTeacherLoginId({}).loginId).toBeNull();
      expect(() =>
        resolveTeacherLoginId({ email: "a@b.edu", password: "teacher" }),
      ).toThrow("Trade and joining year are required");
    });

    it("rejects missing name", async () => {
      mockAdminCaller();
      await expect(createTeacher.run(requestWith({}, "admin-1"))).rejects.toThrow(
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

    it("allows ADMIN to update teacher", async () => {
      mockAdminCaller();
      const result = await updateTeacher.run(
        requestWith({ teacherUid: "teacher-1", status: "INACTIVE" }, "admin-1"),
      );
      expect(result.uid).toBe("teacher-1");
      expect(result.status).toBe("INACTIVE");
      expect(stores.teachers.get("teacher-1")?.status).toBe("INACTIVE");
      expect(auditLogAddMock).toHaveBeenCalledWith(
        expect.objectContaining({
          actorUid: "admin-1",
          targetUid: "teacher-1",
          action: "USER_STATUS_CHANGED",
        }),
      );
    });

    it("blocks owner teacher because updates are ADMIN-only", async () => {
      // updateTeacher is ADMIN-only (requireAdmin runs first, mirroring the
      // server backend); there is no self-service exception for teachers.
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
      mockAdminCaller();
      await expect(
        updateTeacher.run(
          requestWith({ teacherUid: "teacher-1", status: "INVALID_STATUS" }, "admin-1"),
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

    it("allows ADMIN to soft-delete teacher", async () => {
      mockAdminCaller();
      const result = await softDeleteTeacher.run(
        requestWith({ teacherUid: "teacher-1" }, "admin-1"),
      );
      expect(result.uid).toBe("teacher-1");
      expect(result.status).toBe("INACTIVE");
      expect(stores.teachers.get("teacher-1")?.status).toBe("INACTIVE");
      expect(mockedAuth.updateUser).toHaveBeenCalledWith("teacher-1", {
        disabled: true,
      });
      expect(auditLogAddMock).toHaveBeenCalledWith(
        expect.objectContaining({
          actorUid: "admin-1",
          targetUid: "teacher-1",
          action: "USER_STATUS_CHANGED",
        }),
      );
    });

    it("disables Auth account on soft delete", async () => {
      mockAdminCaller();
      await softDeleteTeacher.run(requestWith({ teacherUid: "teacher-1" }, "admin-1"));
      expect(mockedAuth.updateUser).toHaveBeenCalledWith("teacher-1", {
        disabled: true,
      });
    });
  });
});
