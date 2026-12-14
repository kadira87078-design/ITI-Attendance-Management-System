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
const usersDocSetMock = jest.fn(async () => undefined);

let usernameTaken = false;

function mockCallerPrincipal() {
  mockedAuth.getUser.mockResolvedValue({
    uid: "principal-1",
    email: "principal@iti.edu",
    customClaims: { role: "PRINCIPAL" },
  } as any);
  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "audit_logs") {
      return { add: auditLogAddMock };
    }
    if (path === "users") {
      return {
        where: (field: string, _op: string, value: any) => ({
          limit: () => ({
            get: jest.fn(async () => {
              if (usernameTaken) {
                return { empty: false, size: 1, docs: [], forEach: () => {} };
              }
              return { empty: true, size: 0, docs: [], forEach: () => {} };
            }),
          }),
        }),
        doc: jest.fn((id: string) => ({
          get: jest.fn(async () => ({
            exists: true,
            data: () => ({ role: "PRINCIPAL", status: "ACTIVE", email: "principal@iti.edu" }),
          })),
          set: usersDocSetMock,
        })),
      };
    }
    return {
      doc: jest.fn((id: string) => ({
        get: jest.fn(async () => ({
          exists: true,
          data: () => ({ role: "PRINCIPAL", status: "ACTIVE", email: "principal@iti.edu" }),
        })),
        set: usersDocSetMock,
      })),
    };
  });
}

function requestWith(data: any, authUid: string | null = "principal-1") {
  return { auth: authUid == null ? null : { uid: authUid }, data } as any;
}

describe("createUser", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    auditLogAddMock.mockClear();
    usersDocSetMock.mockClear();
    usernameTaken = false;
    mockCallerPrincipal();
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
    expect(usersDocSetMock).toHaveBeenCalledWith(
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
        actorUid: "principal-1",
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

  it("defaults username to the email local part", async () => {
    const result = await createUser.run(
      requestWith({
        email: "Jane@Example.com",
        name: "Jane",
        role: "TEACHER",
      }),
    );

    expect(result.username).toBe("jane");
    expect(usersDocSetMock).toHaveBeenCalledWith(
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
    expect(usersDocSetMock).toHaveBeenCalledWith(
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
    usersDocSetMock.mockRejectedValueOnce(new Error("firestore write failed"));

    await expect(
      createUser.run(requestWith({ email: "abc@example.com", name: "A", role: "STUDENT" })),
    ).rejects.toThrow();
    expect(mockedAuth.deleteUser).toHaveBeenCalledWith("new-user-1");
  });
});