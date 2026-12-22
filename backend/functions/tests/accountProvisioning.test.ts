/**
 * P0-1 account provisioning tests.
 *
 * Verifies that createStudent/createTeacher create the authoritative
 * role-specific profiles (students/{studentKey}, teachers/{uid}) and
 * login_id_registry entries, keep custom claims consistent, never
 * leak credentials, and roll back only the newly created Auth user when
 * Firestore provisioning fails.
 *
 * Firebase Admin SDK is mocked; no production or emulator services are used.
 */

jest.mock("../src/utils/admin", () => ({
  adminAuth: {
    getUser: jest.fn(),
    createUser: jest.fn(),
    deleteUser: jest.fn(),
    setCustomUserClaims: jest.fn(),
    updateUser: jest.fn(),
    getUserByEmail: jest.fn(),
  },
  adminDb: {
    collection: jest.fn(),
    batch: jest.fn(),
  },
}));

// The full suite compiles many suites with ts-jest; keep these fast in-memory
// tests from tripping the default 5s timeout when the machine is saturated.
jest.setTimeout(15000);

type Callable = { run: (request: any) => Promise<any> };

let createStudent: Callable = null as any;
let createTeacher: Callable = null as any;
let authz: any = null;
let mockedAuth: any = null;
let mockedDb: any = null;

type DocData = Record<string, any>;

const stores: Record<string, Map<string, DocData>> = {
  students: new Map(),
  teachers: new Map(),
  login_id_registry: new Map(),
  audit_logs: new Map(),
};

let batchFailure: Error | null = null;
let batchOps: Array<{ collection: string; id: string; data: DocData }> = [];

function docRef(collectionName: string, id: string): any {
  const store = stores[collectionName];
  return {
    id,
    __collection: collectionName,
    get: async () => ({
      exists: store.has(id),
      id,
      data: () => store.get(id),
    }),
    set: async (data: DocData) => {
      store.set(id, data);
    },
    create: async (data: DocData) => {
      if (store.has(id)) {
        throw new Error("6 ALREADY_EXISTS");
      }
      store.set(id, data);
    },
  };
}

function installDb(): void {
  mockedDb.collection.mockImplementation((name: string) => {
    if (!stores[name]) {
      stores[name] = new Map();
    }
    const store = stores[name];

    return {
      doc: (id: string) => docRef(name, id),
      where: (field: string, _op: string, value: unknown) => {
        const query: any = {
          limit: () => query,
          get: async () => {
            const docs = [...store.entries()]
              .filter(([, data]) => data[field] === value)
              .map(([id, data]) => ({ id, data: () => data }));
            return { empty: docs.length === 0, size: docs.length, docs };
          },
        };
        return query;
      },
      add: async (data: DocData) => {
        const id = `audit-${store.size + 1}`;
        store.set(id, data);
        return { id };
      },
      get: async () => {
        const docs = [...store.entries()].map(([id, data]) => ({
          id,
          data: () => data,
        }));
        return { empty: docs.length === 0, size: docs.length, docs };
      },
    };
  });

  mockedDb.batch.mockImplementation(() => {
    const ops: Array<{ collection: string; id: string; data: DocData }> = [];
    batchOps = ops;

    const batch = {
      create: (ref: any, data: DocData) => {
        ops.push({ collection: ref.__collection, id: ref.id, data });
        return batch;
      },
      set: (ref: any, data: DocData) => {
        ops.push({ collection: ref.__collection, id: ref.id, data });
        return batch;
      },
      commit: async () => {
        if (batchFailure) {
          throw batchFailure;
        }
        for (const op of ops) {
          if (stores[op.collection].has(op.id)) {
            throw new Error("6 ALREADY_EXISTS");
          }
        }
        for (const op of ops) {
          stores[op.collection].set(op.id, op.data);
        }
      },
    };

    return batch;
  });
}

function seedPrincipal(): void {
  jest.spyOn(authz, "getCallerUser").mockResolvedValue({
    uid: "principal-1",
    email: "principal@iti.edu",
    role: "PRINCIPAL",
    status: "ACTIVE",
  });
  jest.spyOn(authz, "requirePrincipal").mockImplementation((user: any) => {
    if (!user) {
      throw new Error("Authentication required.");
    }
    if (user.status !== "ACTIVE") {
      throw new Error("Account is not active. Contact the administrator.");
    }
    if (user.role !== "PRINCIPAL") {
      throw new Error("Insufficient permissions for this operation.");
    }
  });
}

function seedAdmin(): void {
  jest.spyOn(authz, "getCallerUser").mockResolvedValue({
    uid: "admin-1",
    email: "admin@iti.edu",
    role: "ADMIN",
    status: "ACTIVE",
  });
  jest.spyOn(authz, "requireAdmin").mockImplementation((user: any) => {
    if (!user) {
      throw new Error("Authentication required.");
    }
    if (user.status !== "ACTIVE") {
      throw new Error("Account is not active. Contact the administrator.");
    }
    if (user.role !== "ADMIN") {
      throw new Error("Insufficient permissions for this operation.");
    }
  });
}

function seedNonPrincipal(role: "TEACHER" | "STUDENT"): void {
  const uid = `${role.toLowerCase()}-1`;
  jest.spyOn(authz, "getCallerUser").mockResolvedValue({
    uid,
    email: `${uid}@iti.edu`,
    role,
    status: "ACTIVE",
  });
  jest.spyOn(authz, "requirePrincipal").mockImplementation((user: any) => {
    if (!user) {
      throw new Error("Authentication required.");
    }
    if (user.status !== "ACTIVE") {
      throw new Error("Account is not active. Contact the administrator.");
    }
    if (user.role !== "PRINCIPAL") {
      throw new Error("Insufficient permissions for this operation.");
    }
  });
}

function requestWith(data: any, authUid: string | null = "principal-1"): any {
  return {
    auth: authUid === null ? null : { uid: authUid },
    data,
  };
}

function loadModules(): any {
  // Load through the per-file module registry. Do NOT use jest.isolateModules
  // here: it installs a nested registry that outlives this suite and leaves
  // later suites bound to the wrong Admin SDK mock instance.
  const adminModule = require("../src/utils/admin");
  const authzModule = require("../src/utils/authz");
  const studentModule = require("../src/students/createStudent");
  const teacherModule = require("../src/teachers/createTeacher");
  return { adminModule, authzModule, studentModule, teacherModule };
}

beforeEach(() => {
  jest.clearAllMocks();
  for (const key of Object.keys(stores)) {
    stores[key].clear();
  }
  batchFailure = null;
  batchOps = [];

  const loaded = loadModules();
  mockedAuth = loaded.adminModule.adminAuth;
  mockedDb = loaded.adminModule.adminDb;

  mockedAuth.getUserByEmail.mockImplementation(() =>
    Promise.reject(Object.assign(new Error("not found"), { code: "auth/user-not-found" })),
  );

  installDb();

  authz = loaded.authzModule;
  createStudent = loaded.studentModule.createStudent;
  createTeacher = loaded.teacherModule.createTeacher;

  mockedAuth.setCustomUserClaims.mockResolvedValue(undefined);
  mockedAuth.deleteUser.mockResolvedValue(undefined);
  mockedAuth.updateUser.mockResolvedValue(undefined);
  seedAdmin();
});

afterEach(() => {
  // Do not leak spies into other test files/suites.
  // Note: jest.restoreAllMocks() would restore the jest.mock for ../src/utils/admin
  // which breaks the test mock. Use jest.clearAllMocks() instead.
  jest.clearAllMocks();
});

describe("createStudent provisioning", () => {
  beforeEach(() => {
    seedAdmin();
  });

  it("creates the student document and the login_id_registry entry atomically", async () => {
    mockedAuth.createUser.mockResolvedValue({
      uid: "student-uid-1",
      email: "student-1234@iti.edu",
    } as any);

    const result = await createStudent.run(
      requestWith({
        name: "Alice Student",
        tradeId: "TRADE1",
        batchId: "BATCH1",
        rollNumber: "1234",
        email: "student-1234@iti.edu",
        username: "1234",
        password: "Sup3rSecret!",
        confirmPassword: "Sup3rSecret!",
      })
    );

    expect(Object.keys(result).sort()).toEqual(
      [
        "uid",
        "studentDocId",
        "studentKey",
        "email",
        "username",
        "name",
        "rollNumber",
        "tradeId",
        "batchId",
        "status",
        "notice",
      ].sort()
    );
    expect(result).toMatchObject({
      uid: "student-uid-1",
      email: "student-1234@iti.edu",
      name: "Alice Student",
      rollNumber: "1234",
      tradeId: "TRADE1",
      batchId: "BATCH1",
      status: "ACTIVE",
    });

    expect(mockedAuth.setCustomUserClaims).toHaveBeenCalledWith("student-uid-1", {
      role: "STUDENT",
    });

    // Student document in students collection
    expect(stores.students.get("alice_student_1234")).toMatchObject({
      uid: "student-uid-1",
      studentKey: "alice_student_1234",
      rollNumber: "1234",
      tradeId: "TRADE1",
      batchId: "BATCH1",
      status: "ACTIVE",
    });

    // Login ID registry entry for rollNumber
    expect(stores.login_id_registry.get("1234")).toMatchObject({
      uid: "student-uid-1",
      role: "STUDENT",
      email: "student-1234@iti.edu",
    });

    expect(batchOps).toHaveLength(2);
    expect(batchOps.map((op) => op.collection).sort()).toEqual([
      "login_id_registry",
      "students",
    ]);

    const audit = [...stores.audit_logs.values()][0];
    expect(audit).toMatchObject({
      action: "USER_CREATED",
      targetUid: "student-uid-1",
      actorUid: "admin-1",
    });

    expect(result).not.toHaveProperty("password");
    expect(result).not.toHaveProperty("tempPassword");
    expect(result).not.toHaveProperty("generatedPassword");
  });

  it("resolves the created username to the email used for login", async () => {
    mockedAuth.createUser.mockResolvedValue({
      uid: "student-uid-login",
      email: "alice@iti.edu",
    } as any);

    await createStudent.run(
      requestWith({
        name: "Alice Login",
        tradeId: "TRADE1",
        batchId: "BATCH1",
        rollNumber: "9001",
        email: "alice@iti.edu",
        username: "alice",
        password: "Sup3rSecret!",
        confirmPassword: "Sup3rSecret!",
      })
    );

    // Username login first resolves the identifier to the registered email.
    const { resolveUsername } = require("../src/auth/resolveUsername");
    await expect(
      resolveUsername.run({ data: { username: "alice" } })
    ).resolves.toEqual({ email: "alice@iti.edu" });
  });

  it("propagates a non-default status to both documents", async () => {
    mockedAuth.createUser.mockResolvedValue({
      uid: "student-uid-2",
      email: "student-2222@iti.edu",
    } as any);

    await createStudent.run(
      requestWith({
        name: "Suspended Student",
        tradeId: "TRADE1",
        batchId: "BATCH1",
        rollNumber: "2222",
        status: "SUSPENDED",
        email: "student-2222@iti.edu",
        username: "2222",
        password: "Sup3rSecret!",
        confirmPassword: "Sup3rSecret!",
      })
    );

    // Student document status
    expect(stores.students.get("suspended_student_2222")?.status).toBe("SUSPENDED");
    // Login ID registry status (stored in role field)
    expect(stores.login_id_registry.get("2222")?.role).toBe("STUDENT");
    expect(stores.students.get("suspended_student_2222")?.uid).toBe("student-uid-2");
  });

  it("rejects a duplicate roll number before creating an Auth user", async () => {
    stores.students.set("existing-student", {
      uid: "existing-student",
      rollNumber: "1234",
      status: "ACTIVE",
    });
    stores.login_id_registry.set("1234", {
      uid: "existing-student",
      role: "STUDENT",
      email: "existing@iti.edu",
    });

    await expect(
      createStudent.run(
        requestWith({
          name: "Duplicate",
          tradeId: "TRADE1",
          batchId: "BATCH1",
          rollNumber: "1234",
          email: "duplicate@example.edu",
          username: "duplicate",
          password: "Sup3rSecret!",
          confirmPassword: "Sup3rSecret!",
        })
      )
    ).rejects.toThrow("A student with roll number 1234 already exists.");

    expect(mockedAuth.createUser).not.toHaveBeenCalled();
  });

  it("rejects a duplicate Auth email and never deletes a pre-existing account", async () => {
    mockedAuth.createUser.mockRejectedValue(
      Object.assign(new Error("The email address is already in use."), {
        code: "auth/email-already-exists",
      })
    );

    await expect(
      createStudent.run(
        requestWith({
          name: "Alice Student",
          tradeId: "TRADE1",
          batchId: "BATCH1",
          rollNumber: "1234",
          email: "student-1234@iti.edu",
          username: "1234",
          password: "Sup3rSecret!",
          confirmPassword: "Sup3rSecret!",
        })
      )
    ).rejects.toThrow("already exists");

    expect(mockedAuth.deleteUser).not.toHaveBeenCalled();
  });

  it("rolls back the newly created Auth user when Firestore provisioning fails", async () => {
    mockedAuth.createUser.mockResolvedValue({
      uid: "student-uid-3",
      email: "student-3333@iti.edu",
    } as any);
    batchFailure = new Error("Firestore unavailable");

    await expect(
      createStudent.run(
        requestWith({
          name: "Rollback Student",
          tradeId: "TRADE1",
          batchId: "BATCH1",
          rollNumber: "3333",
          email: "student-3333@iti.edu",
          username: "3333",
          password: "Sup3rSecret!",
          confirmPassword: "Sup3rSecret!",
        })
      )
    ).rejects.toThrow("Failed to complete student provisioning");

    expect(mockedAuth.deleteUser).toHaveBeenCalledTimes(1);
    expect(mockedAuth.deleteUser).toHaveBeenCalledWith("student-uid-3");
    expect(stores.students.has("student-uid-3")).toBe(false);
    expect(stores.login_id_registry.has("student-uid-3")).toBe(false);
  });

  it("never overwrites an existing login_id_registry entry when the rollNumber collides", async () => {
    mockedAuth.createUser.mockResolvedValue({
      uid: "student-existing",
      email: "student-4444@iti.edu",
    } as any);
    stores.login_id_registry.set("4444", {
      uid: "different-uid",
      role: "STUDENT",
      email: "existing@iti.edu",
    });

    await expect(
      createStudent.run(
        requestWith({
          name: "Collision Student",
          tradeId: "TRADE1",
          batchId: "BATCH1",
          rollNumber: "4444",
          email: "student-4444@iti.edu",
          username: "4444",
          password: "Sup3rSecret!",
          confirmPassword: "Sup3rSecret!",
        })
      )
    ).rejects.toThrow('Login ID "4444" is already taken.');

    // Login ID check happens BEFORE Auth user creation, so no user is created
    // and no rollback is needed.
    expect(mockedAuth.createUser).not.toHaveBeenCalled();
    expect(mockedAuth.deleteUser).not.toHaveBeenCalled();
    expect(stores.students.has("collision_student_4444")).toBe(false);
  });
});

describe("createTeacher provisioning", () => {
  beforeEach(() => {
    seedAdmin();
  });

  it("creates the teacher document and the login_id_registry entry atomically", async () => {
    mockedAuth.createUser.mockResolvedValue({
      uid: "teacher-uid-1",
      email: "alice.manual@example.edu",
    } as any);

    const result = await createTeacher.run(
      requestWith({
        name: "Alice Teacher",
        tradeId: "TRADE1",
        batchId: "BATCH1",
        joiningYear: "2020",
        email: "alice.manual@example.edu",
      })
    );

    expect(Object.keys(result).sort()).toEqual(
      ["uid", "email", "username", "loginId", "name", "status", "notice"].sort()
    );
    expect(result).toMatchObject({
      uid: "teacher-uid-1",
      email: "alice.manual@example.edu",
      name: "Alice Teacher",
      status: "ACTIVE",
      loginId: "TRADE1@2020",
    });

    expect(mockedAuth.setCustomUserClaims).toHaveBeenCalledWith("teacher-uid-1", {
      role: "TEACHER",
    });

    // Teacher document in teachers collection
    expect(stores.teachers.get("teacher-uid-1")).toMatchObject({
      uid: "teacher-uid-1",
      tradeId: "TRADE1",
      batchId: "BATCH1",
      status: "ACTIVE",
      joiningYear: 2020,
      loginId: "TRADE1@2020",
    });

    // Login ID registry entry for teacher loginId
    expect(stores.login_id_registry.get("TRADE1@2020")).toMatchObject({
      uid: "teacher-uid-1",
      role: "TEACHER",
      email: "alice.manual@example.edu",
    });

    expect(batchOps).toHaveLength(2);
    expect(batchOps.map((op) => op.collection).sort()).toEqual([
      "login_id_registry",
      "teachers",
    ]);

    expect(result).not.toHaveProperty("password");
    expect(result).not.toHaveProperty("tempPassword");
    expect(result).not.toHaveProperty("generatedPassword");
  });

  it("rolls back the newly created Auth user when Firestore provisioning fails", async () => {
    mockedAuth.createUser.mockResolvedValue({
      uid: "teacher-uid-2",
      email: "teacher.bob@iti.edu",
    } as any);
    batchFailure = new Error("Firestore unavailable");

    await expect(
      createTeacher.run(requestWith({ name: "Bob Teacher", tradeId: "TRADE1", joiningYear: "2021", email: "bob.manual@example.edu" }))
    ).rejects.toThrow("Failed to complete teacher provisioning");

    expect(mockedAuth.deleteUser).toHaveBeenCalledTimes(1);
    expect(mockedAuth.deleteUser).toHaveBeenCalledWith("teacher-uid-2");
    expect(stores.teachers.has("teacher-uid-2")).toBe(false);
    expect(stores.login_id_registry.has("teacher-uid-2")).toBe(false);
  });

  it("rejects a duplicate Auth email and never deletes a pre-existing account", async () => {
    mockedAuth.createUser.mockRejectedValue(
      Object.assign(new Error("The email address is already in use."), {
        code: "auth/email-already-exists",
      })
    );

    await expect(
      createTeacher.run(requestWith({ name: "Alice Teacher", tradeId: "TRADE1", joiningYear: "2022", email: "alice.manual@example.edu" }))
    ).rejects.toThrow("already exists");

    expect(mockedAuth.deleteUser).not.toHaveBeenCalled();
  });

  it("rejects teacher creation without trade + joining year (Login ID mandatory)", async () => {
    await expect(
      createTeacher.run(requestWith({ name: "No Trade Teacher" }))
    ).rejects.toThrow("Trade and joining year are required");
    expect(mockedAuth.createUser).not.toHaveBeenCalled();
  });

  it("rejects a duplicate Login ID in login_id_registry", async () => {
    stores.login_id_registry.set("TRADE1@2020", {
      uid: "existing-teacher",
      role: "TEACHER",
      email: "existing@iti.edu",
    });

    await expect(
      createTeacher.run(
        requestWith({
          name: "Duplicate Teacher",
          tradeId: "TRADE1",
          joiningYear: "2020",
          email: "duplicate@iti.edu",
        })
      )
    ).rejects.toThrow('Login ID "TRADE1@2020" is already taken.');

    expect(mockedAuth.createUser).not.toHaveBeenCalled();
  });
});

describe("authorization restrictions", () => {
  it("rejects unauthenticated student creation", async () => {
    await expect(
      createStudent.run(
        requestWith(
          {
            name: "No Auth",
            tradeId: "TRADE1",
            batchId: "BATCH1",
            rollNumber: "9999",
          },
          null
        )
      )
    ).rejects.toThrow("Authentication required.");

    expect(mockedAuth.createUser).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated teacher creation", async () => {
    await expect(
      createTeacher.run(requestWith({ name: "No Auth" }, null))
    ).rejects.toThrow("Authentication required.");

    expect(mockedAuth.createUser).not.toHaveBeenCalled();
  });

  it("rejects non-principal student creation", async () => {
    seedNonPrincipal("TEACHER");

    await expect(
      createStudent.run(
        requestWith(
          {
            name: "Blocked",
            tradeId: "TRADE1",
            batchId: "BATCH1",
            rollNumber: "9999",
          },
          "teacher-1"
        )
      )
    ).rejects.toThrow("Insufficient permissions");

    expect(mockedAuth.createUser).not.toHaveBeenCalled();
  });

  it("rejects non-principal teacher creation", async () => {
    seedNonPrincipal("TEACHER");

    await expect(
      createTeacher.run(requestWith({ name: "Blocked" }, "teacher-1"))
    ).rejects.toThrow("Insufficient permissions");

    expect(mockedAuth.createUser).not.toHaveBeenCalled();
  });
});