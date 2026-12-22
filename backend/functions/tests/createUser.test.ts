/**
 * Unit tests for auth/createUser.ts (secure user creation).
 * Firebase Admin SDK is mocked; no production services are used.
 */

jest.mock("../src/utils/admin", () => ({
  adminAuth: {
    getUser: jest.fn(),
    createUser: jest.fn(),
    setCustomUserClaims: jest.fn(),
    deleteUser: jest.fn(),
    getUserByEmail: jest.fn(),
  },
  adminDb: {
    collection: jest.fn(),
  },
}));

import { createUser } from "../src/auth/createUser";
import { adminAuth, adminDb } from "../src/utils/admin";

const mockedAuth = adminAuth as unknown as {
  getUser: jest.Mock;
  createUser: jest.Mock;
  setCustomUserClaims: jest.Mock;
  deleteUser: jest.Mock;
  getUserByEmail: jest.Mock;
};
const mockedDb = adminDb as unknown as { collection: jest.Mock };

const auditLogAddMock = jest.fn(async () => ({ id: "audit-1" }));
const profileDocSetMock = jest.fn(async () => undefined);

let usernameTaken = false;

const roleStores: Record<string, Map<string, unknown>> = {
  admins: new Map(),
  principals: new Map(),
  teachers: new Map(),
  students: new Map(),
};

function mockAdminCaller() {
  mockedAuth.getUser.mockResolvedValue({
    uid: "admin-1",
    email: "admin@iti.edu",
    customClaims: { role: "ADMIN" },
  } as any);
  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "audit_logs") {
      return { add: auditLogAddMock };
    }
    if (path === "admins" || path === "principals" || path === "teachers" || path === "students") {
      return {
        where: (field: string, _op: string, value: any) => ({
          limit: () => ({
            get: jest.fn(async () => {
              if (usernameTaken && field === "username") {
                return { empty: false, size: 1, docs: [], forEach: () => {} };
              }
              return { empty: true, size: 0, docs: [], forEach: () => {} };
            }),
          }),
        }),
        doc: (id: string) => ({
          get: jest.fn(async () => ({
            exists: true,
            data: () => ({ role: path.slice(0, -1).toUpperCase(), status: "ACTIVE", email: "admin@iti.edu" }),
          })),
          set: profileDocSetMock,
        }),
      };
    }
    return { doc: jest.fn() };
  });
}

function requestWith(data: any, authUid: string | null = "admin-1") {
  return { auth: authUid == null ? null : { uid: authUid }, data } as any;
}

describe("createUser", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    auditLogAddMock.mockClear();
    profileDocSetMock.mockClear();
    usernameTaken = false;
    for (const key of Object.keys(roleStores)) {
      roleStores[key as keyof typeof roleStores].clear();
    }
    mockAdminCaller();
    // Default: no account exists with any email.
    mockedAuth.getUserByEmail.mockImplementation(() =>
      Promise.reject(
        Object.assign(new Error("not found"), { code: "auth/user-not-found" }),
      ),
    );
    mockedAuth.createUser.mockResolvedValue({
      uid: "new-user-1",
      email: "teacher@iti.edu",
      displayName: "Jane Doe",
    } as any);
    mockedAuth.setCustomUserClaims.mockResolvedValue(undefined);
    mockedAuth.deleteUser.mockResolvedValue(undefined);
  });

  it("rejects unauthenticated requests", async () => {
    await expect(
      createUser.run(requestWith({ email: "a@b.com", name: "A", role: "STUDENT" }, null)),
    ).rejects.toThrow("Authentication required.");
  });

  it("rejects non-principal callers", async () => {
    mockedAuth.getUser.mockResolvedValue({
      uid: "teacher-1",
      email: "t@iti.edu",
      customClaims: { role: "TEACHER" },
    } as any);
    await expect(
      createUser.run(requestWith({ email: "a@b.com", name: "A", role: "STUDENT" })),
    ).rejects.toThrow("Insufficient permissions");
  });

  it("rejects invalid email", async () => {
    await expect(
      createUser.run(requestWith({ email: "not-an-email", name: "A", role: "STUDENT" })),
    ).rejects.toThrow("valid email");
  });

  it("rejects missing name", async () => {
    await expect(
      createUser.run(requestWith({ email: "a@b.com", name: "", role: "STUDENT" })),
    ).rejects.toThrow("Name is required");
  });

  it("rejects invalid role", async () => {
    await expect(
      createUser.run(requestWith({ email: "a@b.com", name: "A", role: "GUEST" })),
    ).rejects.toThrow("Invalid role");
  });

  it("rejects PRINCIPAL account creation via this endpoint", async () => {
    await expect(
      createUser.run(requestWith({ email: "a@b.com", name: "A", role: "PRINCIPAL" })),
    ).rejects.toThrow("not allowed");
  });

  it("rejects ADMIN account creation via this endpoint", async () => {
    await expect(
      createUser.run(
        requestWith({ email: "admin.new@iti.edu", name: "New Admin", role: "ADMIN" }),
      ),
    ).rejects.toThrow("Creating ADMIN accounts via this endpoint is not allowed");
    expect(mockedAuth.createUser).not.toHaveBeenCalled();
    expect(profileDocSetMock).not.toHaveBeenCalled();
    expect(auditLogAddMock).not.toHaveBeenCalled();
    expect(mockedAuth.setCustomUserClaims).not.toHaveBeenCalled();
  });

  it.each([
    ["principal-1", "PRINCIPAL"],
    ["teacher-1", "TEACHER"],
    ["student-1", "STUDENT"],
  ])("rejects %s from creating an ADMIN account", async (_uid, role) => {
    mockedAuth.getUser.mockResolvedValue({
      uid: _uid,
      email: `${_uid}@iti.edu`,
      customClaims: { role },
    } as any);
    await expect(
      createUser.run(
        requestWith({ email: "admin.new@iti.edu", name: "New Admin", role: "ADMIN" }),
      ),
    ).rejects.toThrow("Insufficient permissions");
    expect(mockedAuth.createUser).not.toHaveBeenCalled();
    expect(profileDocSetMock).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated ADMIN account creation", async () => {
    await expect(
      createUser.run(
        requestWith({ email: "admin.new@iti.edu", name: "New Admin", role: "ADMIN" }, null),
      ),
    ).rejects.toThrow("Authentication required.");
    expect(mockedAuth.createUser).not.toHaveBeenCalled();
    expect(profileDocSetMock).not.toHaveBeenCalled();
  });

  it("rejects duplicate email", async () => {
    mockedAuth.getUserByEmail.mockResolvedValueOnce({ uid: "existing-user" } as any);
    await expect(
      createUser.run(requestWith({ email: "dup@iti.edu", name: "A", role: "STUDENT" })),
    ).rejects.toThrow("already exists");
  });

  it("rejects invalid status", async () => {
    await expect(
      createUser.run(
        requestWith({ email: "a@b.com", name: "A", role: "STUDENT", status: "ARCHIVED" }),
      ),
    ).rejects.toThrow("Invalid status");
  });

  it("creates the user, sets claims, writes profile, audits, and returns no password", async () => {
    const result = await createUser.run(
      requestWith({
        email: "Teacher@ITI.Edu",
        name: " Jane Doe ",
        role: "TEACHER",
        status: "ACTIVE",
      }),
    );

    expect(mockedAuth.createUser).toHaveBeenCalledWith({
      email: "teacher@iti.edu",
      emailVerified: false,
      displayName: "Jane Doe",
      password: expect.any(String),
      disabled: false,
    });
    expect(mockedAuth.setCustomUserClaims).toHaveBeenCalledWith("new-user-1", {
      role: "TEACHER",
    });
    expect(profileDocSetMock).toHaveBeenCalledWith(
      expect.objectContaining({
        uid: "new-user-1",
        name: "Jane Doe",
        email: "teacher@iti.edu",
        username: "teacher",
        role: "TEACHER",
        status: "ACTIVE",
      }),
    );
    expect(mockedAuth.deleteUser).not.toHaveBeenCalled();
    expect(auditLogAddMock).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUid: "admin-1",
        targetUid: "new-user-1",
        action: "USER_CREATED",
      }),
    );

    expect(result.uid).toBe("new-user-1");
    expect(result.email).toBe("teacher@iti.edu");
    expect(result.username).toBe("teacher");
    expect(result.role).toBe("TEACHER");
    expect(result.password).toBeUndefined();
  });

  it("creates a TEACHER without modifying the caller ADMIN claims", async () => {
    const result = await createUser.run(
      requestWith({
        email: "teacher.ok@iti.edu",
        name: "Teacher Ok",
        role: "TEACHER",
      }),
    );

    expect(result.role).toBe("TEACHER");
    expect(mockedAuth.setCustomUserClaims).toHaveBeenCalledWith("new-user-1", {
      role: "TEACHER",
    });
    expect(mockedAuth.setCustomUserClaims).not.toHaveBeenCalledWith(
      "admin-1",
      expect.anything(),
    );
  });

  it("defaults username to the email local part", async () => {
    const result = await createUser.run(
      requestWith({
        email: "Jane@Example.com",
        name: "Jane",
        role: "TEACHER",
      }),
    );

    expect(result.username).toBe("jane");
    expect(profileDocSetMock).toHaveBeenCalledWith(
      expect.objectContaining({ username: "jane" }),
    );
  });

  it("uses the provided username", async () => {
    const result = await createUser.run(
      requestWith({
        email: "jane@example.com",
        name: "Jane",
        role: "TEACHER",
        username: "jane.doe",
      }),
    );

    expect(result.username).toBe("jane.doe");
    expect(profileDocSetMock).toHaveBeenCalledWith(
      expect.objectContaining({ username: "jane.doe" }),
    );
  });

  it("rejects invalid username", async () => {
    await expect(
      createUser.run(
        requestWith({
          email: "jane@example.com",
          name: "Jane",
          role: "TEACHER",
          username: "IN",
        }),
      ),
    ).rejects.toThrow("Username must be 3-32 characters");
  });

  it("rejects duplicate username", async () => {
    usernameTaken = true;
    await expect(
      createUser.run(
        requestWith({
          email: "jane@example.com",
          name: "Jane",
          role: "TEACHER",
          username: "taken",
        }),
      ),
    ).rejects.toThrow('Username "taken" is already taken');
  });

  it("rolls back the Auth user when Firestore write fails", async () => {
    profileDocSetMock.mockRejectedValueOnce(new Error("firestore write failed"));

    await expect(
      createUser.run(requestWith({ email: "abc@example.com", name: "A", role: "STUDENT" })),
    ).rejects.toThrow();
    expect(mockedAuth.deleteUser).toHaveBeenCalledWith("new-user-1");
  });
});