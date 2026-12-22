/**
 * Unit tests for Student Cloud Functions.
 * Firebase Admin SDK is mocked; no production services are used.
 */

jest.mock("../src/utils/admin", () => ({
  adminAuth: {
    getUser: jest.fn(),
    createUser: jest.fn(),
    setCustomUserClaims: jest.fn(),
    deleteUser: jest.fn(),
    updateUser: jest.fn(),
    getUserByEmail: jest.fn(),
  },
  adminDb: {
    collection: jest.fn(),
    batch: jest.fn(),
  },
}));

import { adminAuth, adminDb } from "../src/utils/admin";
import { createStudent, deriveStudentUsername } from "../src/students/createStudent";
import { getStudent } from "../src/students/getStudent";
import { listStudents } from "../src/students/listStudents";
import { updateStudent } from "../src/students/updateStudent";
import { softDeleteStudent } from "../src/students/softDeleteStudent";

const mockedAuth = adminAuth as unknown as {
  getUser: jest.Mock;
  createUser: jest.Mock;
  setCustomUserClaims: jest.Mock;
  deleteUser: jest.Mock;
  updateUser: jest.Mock;
  getUserByEmail: jest.Mock;
};
const mockedDb = adminDb as unknown as {
  collection: jest.Mock;
  batch: jest.Mock;
};

const auditLogAddMock = jest.fn(async () => ({ id: "audit-1" }));

// Global stores for role-specific collections (admins, principals, teachers, students)
const roleStores: Record<string, Map<string, Record<string, any>>> = {
  admins: new Map(),
  principals: new Map(),
  teachers: new Map(),
  students: new Map(),
};

let usersData: Record<string, any>;
const studentDocs = new Map<string, Record<string, any>>();
const assignmentDocs: Record<string, any>[] = [];

function setCaller(uid: string, role: string) {
  mockedAuth.getUser.mockResolvedValue({
    uid,
    email: `${uid}@iti.edu`,
    customClaims: { role },
  } as any);
  usersData = { uid, role, status: "ACTIVE" };
  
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

function seedStudent(uid: string, data: Record<string, any> = {}) {
  const record: Record<string, any> = {
    uid,
    name: "Student",
    email: `${uid}@iti.edu`,
    rollNumber: "1234",
    tradeId: "TRADE1",
    batchId: "BATCH1",
    status: "ACTIVE",
    deviceUserId: null,
    ...data,
  };
  studentDocs.set(uid, record);
}

function seedAssignment(data: Record<string, any>) {
  assignmentDocs.push(data);
}

function makeQuerySnapshot(docs: Array<{ id: string; data: () => any }>) {
  return {
    empty: docs.length === 0,
    size: docs.length,
    docs,
    forEach: (callback: (doc: { id: string; data: () => any }) => void) => {
      docs.forEach(callback);
    },
  };
}

function matchesFilter(data: Record<string, any>, field: string, value: any): boolean {
  const actual = data[field];
  if (Array.isArray(value)) {
    return value.includes(actual);
  }
  return actual === value;
}

function makeChainableQuery(filters: Array<[string, any]>) {
  const query: any = {
    where: (field: string, _op: string, value: any) => {
      filters.push([field, value]);
      return query;
    },
    limit: () => query,
    get: jest.fn(async () => {
      let docs = Array.from(studentDocs.entries()).map(([id, data]) => ({
        id,
        data: () => data,
      }));
      for (const [field, value] of filters) {
        docs = docs.filter((doc) => matchesFilter(doc.data(), field, value));
      }
      return makeQuerySnapshot(docs);
    }),
  };
  return query;
}

function installDb() {
  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "users") {
      return {
        doc: (id: string) => ({
          get: jest.fn(async () => ({ id, exists: true, data: () => usersData })),
        }),
        where: (field: string, _op: string, value: any) => {
          const docs =
            usersData && (usersData as any)[field] === value
              ? [{ id: usersData.uid, data: () => usersData }]
              : [];
          const query: any = {
            limit: () => query,
            get: jest.fn(async () => makeQuerySnapshot(docs)),
          };
          return query;
        },
      };
    }
    // Handle role-specific collections (admins, principals, teachers, students) FIRST
    // because "students" collection is BOTH student records AND role-specific profiles
    if (roleStores[path]) {
      const store = roleStores[path];
      // For "students" collection, also merge with studentDocs for tradeId/batchId queries
      if (path === "students") {
        return {
          doc: (id: string) => ({
            get: jest.fn(async () => {
              const roleData = store.get(id) || {};
              const studentData = studentDocs.get(id) || {};
              const merged = { ...roleData, ...studentData };
              return Object.keys(merged).length > 0
                ? { id, exists: true, data: () => merged }
                : { id, exists: false, data: () => undefined };
            }),
            set: jest.fn(async (data: Record<string, any>) => {
              studentDocs.set(id, { ...(studentDocs.get(id) || {}), ...data });
              store.set(id, { ...(store.get(id) || {}), ...data });
            }),
            update: jest.fn(async (data: Record<string, any>) => {
              const currentStudent = studentDocs.get(id) ?? { uid: id };
              studentDocs.set(id, { ...currentStudent, ...data });
              const currentRole = store.get(id) ?? { uid: id };
              store.set(id, { ...currentRole, ...data });
            }),
            create: jest.fn(),
            delete: jest.fn(),
          }),
          where: (field: string, _op: string, value: any) =>
            makeChainableQuery([[field, value]]),
        };
      }
      // Other role-specific collections (admins, principals, teachers)
      return {
        doc: (id: string) => ({
          get: jest.fn(async () => {
            const data = store.get(id);
            return data
              ? { id, exists: true, data: () => data }
              : { id, exists: false, data: () => undefined };
          }),
          set: jest.fn(),
          update: jest.fn(),
          create: jest.fn(),
          delete: jest.fn(),
        }),
        where: (field: string, _op: string, value: any) => ({
          limit: () => ({
            get: jest.fn(async () => {
              const docs = Array.from(store.entries())
                .filter(([, data]) => data[field] === value)
                .map(([id, data]) => ({ id, data: () => data }));
              return makeQuerySnapshot(docs);
            }),
          }),
        }),
      };
    }
    if (path === "teacher_assignments") {
      return {
        where: (field: string, _op: string, value: any) => ({
          get: jest.fn(async () => {
            const docs = assignmentDocs
              .filter((a) => a[field] === value)
              .map((a, index) => ({ id: `assignment-${index}`, data: () => a }));
            return makeQuerySnapshot(docs);
          }),
        }),
      };
    }
    if (path === "audit_logs") {
      return { add: auditLogAddMock };
    }
    if (path === "login_id_registry") {
      const store = new Map<string, Record<string, any>>();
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
    if (path === "trades") {
      return {
        doc: (id: string) => ({
          get: jest.fn(async () => ({
            exists: true,
            data: () => ({ id, code: "T1", name: "Trade 1", status: "ACTIVE" }),
          })),
        }),
      };
    }
    if (path === "batches") {
      return {
        doc: (id: string) => ({
          get: jest.fn(async () => ({
            exists: true,
            data: () => ({ id, name: "Batch 1", status: "ACTIVE" }),
          })),
        }),
      };
    }
    return { doc: jest.fn(), get: jest.fn() };
  });
}

function installBatch() {
  mockedDb.batch.mockImplementation(() => ({
    create: jest.fn(),
    set: jest.fn(),
    update: jest.fn(),
    commit: jest.fn(async () => undefined),
  }));
}

function requestWith(data: any, authUid: string | null = "admin-1") {
  return { auth: authUid == null ? null : { uid: authUid }, data } as any;
}

function adminRequestWith(data: any) {
  return requestWith(data, "admin-1");
}

beforeEach(() => {
  jest.clearAllMocks();
  auditLogAddMock.mockClear();
  usersData = { uid: "principal-1", role: "PRINCIPAL", status: "ACTIVE" };
  studentDocs.clear();
  assignmentDocs.length = 0;
  // Clear role-specific collection stores
  for (const key of Object.keys(roleStores)) {
    roleStores[key].clear();
  }
  installDb();
  installBatch();
  mockedAuth.getUser.mockResolvedValue({
    uid: "principal-1",
    email: "principal@iti.edu",
    customClaims: { role: "PRINCIPAL" },
  } as any);
  mockedAuth.createUser.mockResolvedValue({ uid: "student-1" } as any);
  mockedAuth.setCustomUserClaims.mockResolvedValue(undefined);
  mockedAuth.deleteUser.mockResolvedValue(undefined);
  mockedAuth.updateUser.mockResolvedValue(undefined);
  mockedAuth.getUserByEmail.mockImplementation(() =>
    Promise.reject(Object.assign(new Error("not found"), { code: "auth/user-not-found" })),
  );
});

describe("Students - Cloud Functions", () => {
  describe("createStudent", () => {
    beforeEach(() => {
      setCaller("admin-1", "ADMIN");
    });

    it("rejects unauthenticated requests", async () => {
      await expect(
        createStudent.run(
          requestWith({ name: "A", tradeId: "TRADE1", batchId: "BATCH1", rollNumber: "1234" }, null),
        ),
      ).rejects.toThrow("Authentication required.");
    });

    it("rejects non-admin callers", async () => {
      setCaller("teacher-1", "TEACHER");
      await expect(
        createStudent.run(
          requestWith({ name: "A", tradeId: "TRADE1", batchId: "BATCH1", rollNumber: "1234" }, "teacher-1"),
        ),
      ).rejects.toThrow("Insufficient permissions");
    });

    it("rejects missing name", async () => {
      await expect(
        createStudent.run(adminRequestWith({ tradeId: "TRADE1", batchId: "BATCH1", rollNumber: "1234" })),
      ).rejects.toThrow("Name is required.");
    });

    it("rejects duplicate roll number", async () => {
      seedStudent("student-9", { rollNumber: "1234" });
      await expect(
        createStudent.run(
          adminRequestWith({
            name: "A",
            tradeId: "TRADE1",
            batchId: "BATCH1",
            rollNumber: "1234",
            email: "a@b.com",
            username: "abc",
            password: "Sup3rSecret!",
            confirmPassword: "Sup3rSecret!",
          }),
        ),
      ).rejects.toThrow("A student with roll number 1234 already exists.");
    });

    it("creates student successfully with ADMIN", async () => {
      mockedAuth.createUser.mockResolvedValue({ uid: "student-1" } as any);
      const result = await createStudent.run(
        adminRequestWith({
          name: "Test Student",
          tradeId: "TRADE1",
          batchId: "BATCH1",
          rollNumber: "1234",
          email: "test.student@example.edu",
          username: "test.student",
          password: "Sup3rSecret!",
          confirmPassword: "Sup3rSecret!",
          status: "ACTIVE",
        }),
      );
      expect(result.uid).toBe("student-1");
      expect(result.rollNumber).toBe("1234");
      expect(result.status).toBe("ACTIVE");
      expect(result.name).toBe("Test Student");
      expect(result.email).toBe("test.student@example.edu");
      expect(result.username).toBe("test.student");
      expect(mockedAuth.createUser).toHaveBeenCalledWith(
        expect.objectContaining({
          email: "test.student@example.edu",
          password: "Sup3rSecret!",
        }),
      );
      expect(mockedAuth.setCustomUserClaims).toHaveBeenCalledWith("student-1", {
        role: "STUDENT",
      });
      expect(auditLogAddMock).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "USER_CREATED",
          targetUid: "student-1",
        }),
      );
    });

    it("rejects missing email", async () => {
      await expect(
        createStudent.run(
          requestWith({
            name: "A",
            tradeId: "TRADE1",
            batchId: "BATCH1",
            rollNumber: "1234",
            username: "abc",
            password: "Sup3rSecret!",
            confirmPassword: "Sup3rSecret!",
          }),
        ),
      ).rejects.toThrow("A valid email is required.");
    });

    it("rejects invalid email", async () => {
      await expect(
        createStudent.run(
          adminRequestWith({
            name: "A",
            tradeId: "TRADE1",
            batchId: "BATCH1",
            rollNumber: "1234",
            email: "not-an-email",
            username: "abc",
            password: "Sup3rSecret!",
            confirmPassword: "Sup3rSecret!",
          }),
        ),
      ).rejects.toThrow("A valid email is required.");
    });

    it("rejects duplicate email", async () => {
      mockedAuth.getUserByEmail.mockResolvedValue({ uid: "existing" } as any);
      await expect(
        createStudent.run(
          adminRequestWith({
            name: "A",
            tradeId: "TRADE1",
            batchId: "BATCH1",
            rollNumber: "1234",
            email: "dup@iti.edu",
            username: "abc",
            password: "Sup3rSecret!",
            confirmPassword: "Sup3rSecret!",
          }),
        ),
      ).rejects.toThrow("already exists");
    });

    it("derives username from roll when missing (username optional)", async () => {
      const result = await createStudent.run(
        adminRequestWith({
          name: "A",
          tradeId: "TRADE1",
          batchId: "BATCH1",
          rollNumber: "1234",
          email: "a@b.com",
          password: "Sup3rSecret!",
          confirmPassword: "Sup3rSecret!",
        }),
      );
      expect(result.username).toBe("1234");
    });

    it("rejects invalid username", async () => {
      await expect(
        createStudent.run(
          adminRequestWith({
            name: "A",
            tradeId: "TRADE1",
            batchId: "BATCH1",
            rollNumber: "1234",
            email: "a@b.com",
            username: "IN",
            password: "Sup3rSecret!",
            confirmPassword: "Sup3rSecret!",
          }),
        ),
      ).rejects.toThrow("Username must be 3-32 characters");
    });

    it("rejects duplicate username", async () => {
      // Set up duplicate username in teachers role-specific collection
      roleStores.teachers.set("existing-1", { uid: "existing-1", username: "abc", role: "TEACHER", status: "ACTIVE" });
      await expect(
        createStudent.run(
          adminRequestWith({
            name: "A",
            tradeId: "TRADE1",
            batchId: "BATCH1",
            rollNumber: "1234",
            email: "a@b.com",
            username: "abc",
            password: "Sup3rSecret!",
            confirmPassword: "Sup3rSecret!",
          }),
        ),
      ).rejects.toThrow('Username "abc" is already taken');
    });

    it("rejects missing password", async () => {
      await expect(
        createStudent.run(
          adminRequestWith({
            name: "A",
            tradeId: "TRADE1",
            batchId: "BATCH1",
            rollNumber: "1234",
            email: "a@b.com",
            username: "abc",
            confirmPassword: "Sup3rSecret!",
          }),
        ),
      ).rejects.toThrow("Password is required.");
    });

    it("rejects password mismatch", async () => {
      await expect(
        createStudent.run(
          adminRequestWith({
            name: "A",
            tradeId: "TRADE1",
            batchId: "BATCH1",
            rollNumber: "1234",
            email: "a@b.com",
            username: "abc",
            password: "Sup3rSecret!",
            confirmPassword: "Different1!",
          }),
        ),
      ).rejects.toThrow("Password and confirm password must match.");
    });

    it("rejects a password shorter than Firebase's minimum", async () => {
      await expect(
        createStudent.run(
          adminRequestWith({
            name: "A",
            tradeId: "TRADE1",
            batchId: "BATCH1",
            rollNumber: "1234",
            email: "a@b.com",
            username: "abc",
            password: "short",
            confirmPassword: "short",
          }),
        ),
      ).rejects.toThrow("Password must be at least 6 characters.");
    });
  });

  describe("getStudent", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        getStudent.run(requestWith({ studentUid: "student-1" }, null)),
      ).rejects.toThrow("Authentication required.");
    });

    it("allows STUDENT to read own record", async () => {
      setCaller("student-1", "STUDENT");
      seedStudent("student-1");
      const result = await getStudent.run(requestWith({ studentUid: "student-1" }, "student-1"));
      expect(result.uid).toBe("student-1");
    });

    it("allows TEACHER to read students within assigned trade/batch", async () => {
      setCaller("teacher-1", "TEACHER");
      seedStudent("student-1");
      seedAssignment({ teacherUid: "teacher-1", tradeId: "TRADE1", batchId: "BATCH1" });
      const result = await getStudent.run(requestWith({ studentUid: "student-1" }, "teacher-1"));
      expect(result.uid).toBe("student-1");
    });

    it("rejects STUDENT reading another student's record", async () => {
      setCaller("student-2", "STUDENT");
      seedStudent("student-1");
      await expect(
        getStudent.run(requestWith({ studentUid: "student-1" }, "student-2")),
      ).rejects.toThrow("Students may read only their own records.");
    });

    it("allows PRINCIPAL to read all students", async () => {
      setCaller("principal-1", "PRINCIPAL");
      seedStudent("student-1");
      const result = await getStudent.run(requestWith({ studentUid: "student-1" }, "principal-1"));
      expect(result.uid).toBe("student-1");
    });
  });

  describe("listStudents", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(listStudents.run(requestWith({}, null))).rejects.toThrow(
        "Authentication required.",
      );
    });

    it("allows PRINCIPAL to see all students with filters", async () => {
      setCaller("principal-1", "PRINCIPAL");
      seedStudent("student-1", { tradeId: "TRADE1", batchId: "BATCH1", status: "ACTIVE" });
      const result = await listStudents.run(
        requestWith({ tradeId: "TRADE1", batchId: "BATCH1", status: "ACTIVE" }, "principal-1"),
      );
      expect(result.students).toBeDefined();
      expect(result.total).toBe(1);
    });

    it("allows TEACHER to see students within assigned trade/batch", async () => {
      setCaller("teacher-1", "TEACHER");
      seedStudent("student-1", { tradeId: "TRADE1", batchId: "BATCH1", status: "ACTIVE" });
      seedAssignment({ teacherUid: "teacher-1", tradeId: "TRADE1", batchId: "BATCH1" });
      const result = await listStudents.run(requestWith({ tradeId: "TRADE1" }, "teacher-1"));
      expect(result.students).toBeDefined();
      expect(result.total).toBe(1);
    });

    it("allows STUDENT to see only own record", async () => {
      setCaller("student-1", "STUDENT");
      seedStudent("student-1");
      const result = await listStudents.run(requestWith({}, "student-1"));
      expect(result.students).toBeDefined();
      expect(result.total).toBe(1);
    });
  });

  describe("updateStudent", () => {
    beforeEach(() => { setCaller("admin-1", "ADMIN"); });
    it("rejects unauthenticated requests", async () => {
      await expect(
        updateStudent.run(requestWith({ studentUid: "student-1" }, null)),
      ).rejects.toThrow("Authentication required.");
    });

    it("allows ADMIN to update student", async () => {
      seedStudent("student-1");
      const result = await updateStudent.run(
        adminRequestWith({ studentUid: "student-1", status: "INACTIVE" }),
      );
      expect(result.uid).toBe("student-1");
      expect(result.status).toBe("INACTIVE");
    });

    it("blocks non-PRINCIPAL from updating students", async () => {
      setCaller("teacher-1", "TEACHER");
      await expect(
        updateStudent.run(requestWith({ studentUid: "student-1" }, "teacher-1")),
      ).rejects.toThrow("Insufficient permissions for this operation.");
    });

    it("blocks STUDENT from updating own record", async () => {
      setCaller("student-1", "STUDENT");
      await expect(
        updateStudent.run(requestWith({ studentUid: "student-1", rollNumber: "5678" }, "student-1")),
      ).rejects.toThrow("Insufficient permissions for this operation.");
    });

    it("validates roll number uniqueness", async () => {
      seedStudent("student-1", { rollNumber: "9999" });
      seedStudent("student-2", { rollNumber: "1234" });
      await expect(
        updateStudent.run(adminRequestWith({ studentUid: "student-1", rollNumber: "1234" })),
      ).rejects.toThrow("A student with roll number 1234 already exists.");
    });
  });

  describe("softDeleteStudent", () => {
    beforeEach(() => { setCaller("admin-1", "ADMIN"); });
    it("rejects unauthenticated requests", async () => {
      await expect(
        softDeleteStudent.run(requestWith({ studentUid: "student-1" }, null)),
      ).rejects.toThrow("Authentication required.");
    });

    it("blocks non-PRINCIPAL from soft-deleting students", async () => {
      setCaller("teacher-1", "TEACHER");
      await expect(
        softDeleteStudent.run(requestWith({ studentUid: "student-1" }, "teacher-1")),
      ).rejects.toThrow("Insufficient permissions for this operation.");
    });

    it("allows ADMIN to soft-delete student", async () => {
      seedStudent("student-1");
      const result = await softDeleteStudent.run(adminRequestWith({ studentUid: "student-1" }));
      expect(result.uid).toBe("student-1");
      expect(result.status).toBe("INACTIVE");
      expect(mockedAuth.updateUser).toHaveBeenCalledWith("student-1", {
        disabled: true,
      });
    });

    it("disables Auth account on soft delete", async () => {
      seedStudent("student-1");
      await softDeleteStudent.run(adminRequestWith({ studentUid: "student-1" }));
      expect(mockedAuth.updateUser).toHaveBeenCalledWith("student-1", {
        disabled: true,
      });
    });
  });
});

describe("deriveStudentUsername (mirror)", () => {
  const RE = /^[a-z0-9._-]{3,32}$/;
  it("keeps normal rolls, pads short rolls, truncates long rolls", () => {
    expect(deriveStudentUsername("S9601")).toBe("s9601");
    expect(deriveStudentUsername("1")).toBe("student-1");
    const long = deriveStudentUsername("R".repeat(40));
    expect(long).toHaveLength(32);
    expect(RE.test(long)).toBe(true);
    expect(RE.test(deriveStudentUsername("AB"))).toBe(true);
  });
});
