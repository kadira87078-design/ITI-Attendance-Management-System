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
    getUserByEmail: jest.fn(),
  },
  adminDb: { collection: jest.fn(), batch: jest.fn() },
}));

import { adminAuth, adminDb } from "../src/utils/admin";
import { resolveTeacherLoginId } from "../src/teachers/createTeacher";

let mockedAuth: {
  getUser: jest.Mock;
  updateUser: jest.Mock;
  createUser: jest.Mock;
  deleteUser: jest.Mock;
  setCustomUserClaims: jest.Mock;
  getUserByEmail: jest.Mock;
} = null as any;
let mockedDb: { collection: jest.Mock; batch: jest.Mock } = null as any;

const auditLogAddMock = jest.fn(async () => ({ id: "audit-1" }));
const batchCreateMock = jest.fn();
const batchCommitMock = jest.fn(async () => undefined);

// Global stores for role-specific collections (admins, principals, teachers, students)
const roleStores: Record<string, Map<string, Record<string, any>>> = {
  admins: new Map(),
  principals: new Map(),
  teachers: new Map(),
  students: new Map(),
};

interface Stores {
  teachers: Map<string, Record<string, any>>;
  trades: Map<string, Record<string, any>>;
  batches: Map<string, Record<string, any>>;
  login_id_registry: Map<string, Record<string, any>>;
}

let stores: Stores;

// users store for loginId/username queries in createTeacher
const usersStore = new Map<string, Record<string, any>>();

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
      [
        "teacher-2",
        {
          uid: "teacher-2",
          name: "Teacher Two",
          email: "teacher2@iti.edu",
          tradeId: "TRADE2",
          batchId: "BATCH2",
          status: "ACTIVE",
          createdAt: new Date(),
        },
      ],
    ]),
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
      [
        "TRADE2",
        {
          id: "TRADE2",
          code: "T2",
          name: "Trade 2",
          fullName: "Trade Two",
          level: "Level 2",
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
      [
        "BATCH2",
        {
          id: "BATCH2",
          name: "Batch 2",
          tradeId: "TRADE2",
          academicYear: "2024",
          status: "ACTIVE",
        },
      ],
    ]),
    login_id_registry: new Map(),
  };
  // Clear and seed role-specific collections
  for (const key of Object.keys(roleStores)) {
    roleStores[key].clear();
  }
  roleStores.principals.set("principal-1", { uid: "principal-1", role: "PRINCIPAL", status: "ACTIVE", email: "principal@iti.edu" });
  roleStores.admins.set("admin-1", { uid: "admin-1", role: "ADMIN", status: "ACTIVE", email: "admin@iti.edu" });
  roleStores.teachers.set("teacher-1", { uid: "teacher-1", role: "TEACHER", status: "ACTIVE", email: "teacher@iti.edu" });
  roleStores.teachers.set("teacher-2", { uid: "teacher-2", role: "TEACHER", status: "ACTIVE", email: "teacher2@iti.edu" });
  roleStores.students.set("student-1", { uid: "student-1", role: "STUDENT", status: "ACTIVE", email: "student@iti.edu" });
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
    delete: jest.fn(async () => {
      store.delete(id);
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

function makeUsersCollection() {
  const query: Record<string, any> = {
    get: jest.fn(async () => ({
      docs: Array.from(usersStore.entries()).map(([id, data]) => snapshotFor(id, data)),
    })),
  };
  query.where = jest.fn((field: string, _op: string, value: any) => {
    const filteredQuery: Record<string, any> = {
      get: jest.fn(async () => {
        const docs = Array.from(usersStore.entries())
          .filter(([, data]) => data[field] === value)
          .map(([id, data]) => snapshotFor(id, data));
        return { docs, empty: docs.length === 0, size: docs.length };
      }),
    };
    filteredQuery.limit = jest.fn(() => filteredQuery);
    return filteredQuery;
  });
  query.doc = jest.fn((id: string) => makeDocRef(usersStore, id));
  return query;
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

function makeTeacherQuery(filters: Array<[string, any]>) {
  const query: Record<string, any> = {
    where: (field: string, _op: string, value: any) => {
      filters.push([field, value]);
      return query;
    },
    limit: () => query,
    get: jest.fn(async () => {
      let docs = Array.from(stores.teachers.entries()).map(([id, data]) => ({
        id,
        data: () => data,
      }));
      // Also include role-specific teacher profiles
      for (const [id, data] of roleStores.teachers.entries()) {
        if (!stores.teachers.has(id)) {
          docs.push({ id, data: () => data });
        }
      }
      for (const [field, value] of filters) {
        docs = docs.filter((doc) => doc.data()[field] === value);
      }
      return { docs, empty: docs.length === 0, size: docs.length };
    }),
  };
  return query;
}

function installDb() {
  mockedDb.collection.mockImplementation((path: string) => {
    // Handle "teachers" collection FIRST - it serves BOTH as teacher records (with tradeId, batchId)
    // AND as role-specific profiles for TEACHER role
    if (path === "teachers") {
      const baseQuery = makeTeacherQuery([]);
      return {
        doc: (id: string) => ({
          get: jest.fn(async () => {
            // Check role-specific store first (for getCallerUser)
            const roleData = roleStores.teachers.get(id);
            if (roleData) {
              return { id, exists: true, data: () => roleData };
            }
            // Fall back to teacher records
            const teacherData = stores.teachers.get(id);
            return teacherData
              ? { id, exists: true, data: () => teacherData }
              : { id, exists: false, data: () => undefined };
          }),
          set: jest.fn(async (data: Record<string, any>) => {
            stores.teachers.set(id, { ...data });
            return { id };
          }),
          update: jest.fn(async (data: Record<string, any>) => {
            const current = stores.teachers.get(id) ?? {};
            stores.teachers.set(id, { ...current, ...data });
            // Also update role-specific store if it exists
            if (roleStores.teachers.has(id)) {
              const roleData = roleStores.teachers.get(id)!;
              roleStores.teachers.set(id, { ...roleData, ...data });
            }
            return { id };
          }),
          delete: jest.fn(async () => {
            stores.teachers.delete(id);
            return { id };
          }),
        }),
        where: baseQuery.where,
        limit: baseQuery.limit,
        get: baseQuery.get,
      };
    }
    
    // Handle other role-specific collections (admins, principals, students)
    if (roleStores[path]) {
      const store = roleStores[path];
      const query: Record<string, any> = {
        get: jest.fn(async () => ({
          docs: Array.from(store.entries()).map(([id, data]) => snapshotFor(id, data)),
        })),
      };
      query.where = jest.fn((field: string, _op: string, value: any) => {
        const filteredQuery: Record<string, any> = {
          get: jest.fn(async () => {
            const docs = Array.from(store.entries())
              .filter(([, data]) => data[field] === value)
              .map(([id, data]) => snapshotFor(id, data));
            return { docs, empty: docs.length === 0, size: docs.length };
          }),
        };
        filteredQuery.limit = jest.fn(() => filteredQuery);
        return filteredQuery;
      });
      query.doc = jest.fn((id: string) => ({
        get: jest.fn(async () => {
          const data = store.get(id);
          return data
            ? { id, exists: true, data: () => data }
            : { id, exists: false, data: () => undefined };
        }),
      }));
      return query;
    }
    
    if (path === "trades") {
      return makeCollection(stores.trades);
    }
    if (path === "batches") {
      return makeCollection(stores.batches);
    }
    if (path === "users") {
      return makeUsersCollection();
    }
    if (path === "audit_logs") {
      return { add: auditLogAddMock };
    }
    if (path === "login_id_registry") {
      const store = stores.login_id_registry;
      return {
        doc: (id: string) => ({
          get: jest.fn(async () => {
            const data = store.get(id);
            return data
              ? { id, exists: true, data: () => data }
              : { id, exists: false, data: () => undefined };
          }),
          create: jest.fn(async (data: Record<string, any>) => {
            if (store.has(id)) {
              throw new Error("6 ALREADY_EXISTS");
            }
            store.set(id, { ...data });
          }),
        }),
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

function loadModules(): any {
  // Load through the per-file module registry. Do NOT use jest.isolateModules
  // here: it installs a nested registry that outlives this suite and leaves
  // later suites bound to the wrong Admin SDK mock instance.
  const adminModule = require("../src/utils/admin");
  const authzModule = require("../src/utils/authz");
  const teacherModule = require("../src/teachers");
  return { adminModule, authzModule, teacherModule };
}

let createTeacher: any = null;
let listTeachers: any = null;
let updateTeacher: any = null;
let softDeleteTeacher: any = null;
let authz: any = null;

beforeEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  auditLogAddMock.mockClear();
  batchCreateMock.mockClear();
  batchCommitMock.mockClear();
  usersStore.clear();
  seedStores();
  
  const loaded = loadModules();
  mockedAuth = loaded.adminModule.adminAuth;
  mockedDb = loaded.adminModule.adminDb;
  
  authz = loaded.authzModule;
  createTeacher = loaded.teacherModule.createTeacher;
  listTeachers = loaded.teacherModule.listTeachers;
  updateTeacher = loaded.teacherModule.updateTeacher;
  softDeleteTeacher = loaded.teacherModule.softDeleteTeacher;
  
  mockedAuth.getUserByEmail.mockImplementation(() =>
    Promise.reject(Object.assign(new Error("not found"), { code: "auth/user-not-found" })),
  );
  
  installDb();
  
  mockedAuth.setCustomUserClaims.mockResolvedValue(undefined);
  mockedAuth.deleteUser.mockResolvedValue(undefined);
  mockedAuth.updateUser.mockResolvedValue(undefined);
  setCaller("principal-1", "PRINCIPAL");
  mockedAuth.createUser.mockResolvedValue({
    uid: "teacher-new",
    email: "teacher.test.teacher@iti.edu",
    customClaims: {},
  });
});

afterEach(() => {
  // Do not leak spies into other test files/suites.
  jest.restoreAllMocks();
});

describe("Teachers - Cloud Functions", () => {
  describe("createTeacher", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(createTeacher.run(requestWith({}, null))).rejects.toThrow(
        "Authentication required.",
      );
    });

    it("rejects non-admin callers", async () => {
      setCaller("teacher-1", "TEACHER");
      await expect(createTeacher.run(requestWith({}, "teacher-1"))).rejects.toThrow(
        "Insufficient permissions",
      );
    });

    it("rejects PRINCIPAL callers (ADMIN-only creation)", async () => {
      await expect(
        createTeacher.run(requestWith({ name: "Nope", tradeId: "TRADE1", joiningYear: "2020" })),
      ).rejects.toThrow("Insufficient permissions");
      expect(mockedAuth.createUser).not.toHaveBeenCalled();
    });

    it("creates teacher successfully with ADMIN and TRADE@JOINING_YEAR login ID", async () => {
      setCaller("admin-1", "ADMIN");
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
      expect(batchCreateMock).toHaveBeenCalled();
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
      expect(result).not.toHaveProperty("password");
      expect(result).not.toHaveProperty("tempPassword");
      expect(result).not.toHaveProperty("generatedPassword");
    });

    it("honors ADMIN-supplied credentials and derives year from joiningDate", async () => {
      setCaller("admin-1", "ADMIN");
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

    it("rejects duplicate Login ID in login_id_registry", async () => {
      setCaller("admin-1", "ADMIN");
      stores.login_id_registry.set("TRADE1@2020", {
        uid: "existing-teacher",
        role: "TEACHER",
        email: "existing@iti.edu",
      });

      await expect(
        createTeacher.run(
          requestWith({
            name: "Dup",
            tradeId: "TRADE1",
            joiningYear: "2020",
            email: "dup@test.edu",
          }, "admin-1"),
        ),
      ).rejects.toThrow('Login ID "TRADE1@2020" is already taken.');

      expect(mockedAuth.createUser).not.toHaveBeenCalled();
    });

    it("rejects duplicate Login ID via same trade + joining year teacher", async () => {
      setCaller("admin-1", "ADMIN");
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
      setCaller("admin-1", "ADMIN");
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
      setCaller("admin-1", "ADMIN");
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
      expect(result.teachers.map((teacher: any) => teacher.uid).sort()).toEqual(["teacher-1", "teacher-2"]);
    });

    it("allows TEACHER to see teachers within scope", async () => {
      setCaller("teacher-1", "TEACHER");
      const result = await listTeachers.run(requestWith({}, "teacher-1"));
      expect(result.teachers).toBeDefined();
      expect(result.teachers.map((teacher: any) => teacher.uid)).toEqual(["teacher-1"]);
    });

    it("blocks STUDENT from listing teachers", async () => {
      setCaller("student-1", "STUDENT");
      await expect(listTeachers.run(requestWith({}, "student-1"))).rejects.toThrow(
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
      setCaller("admin-1", "ADMIN");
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
      setCaller("teacher-1", "TEACHER");
      await expect(
        updateTeacher.run(
          requestWith({ teacherUid: "teacher-1", status: "INACTIVE" }, "teacher-1"),
        ),
      ).rejects.toThrow("Insufficient permissions");
      expect(stores.teachers.get("teacher-1")?.status).toBe("ACTIVE");
    });

    it("blocks other teachers from updating different records", async () => {
      setCaller("teacher-2", "TEACHER");
      await expect(
        updateTeacher.run(
          requestWith({ teacherUid: "teacher-1", status: "INACTIVE" }, "teacher-2"),
        ),
      ).rejects.toThrow("Insufficient permissions");
    });

    it("validates status value", async () => {
      setCaller("admin-1", "ADMIN");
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
      setCaller("admin-1", "ADMIN");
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
      setCaller("admin-1", "ADMIN");
      await softDeleteTeacher.run(requestWith({ teacherUid: "teacher-1" }, "admin-1"));
      expect(mockedAuth.updateUser).toHaveBeenCalledWith("teacher-1", {
        disabled: true,
      });
    });
  });
});