/**
 * Unit tests for authentication and authorization helpers (utils/authz.ts).
 * Firebase Admin SDK is mocked; no production services are used.
 */

jest.mock("../src/utils/admin", () => ({
  adminAuth: {
    getUser: jest.fn(),
  },
  adminDb: {
    collection: jest.fn(),
  },
}), { virtual: true });

import { adminAuth, adminDb } from "../src/utils/admin";
import {
  getCallerUser,
  requirePrincipal,
  requireTeacherOrAbove,
  requireAnyAuthenticated,
} from "../src/utils/authz";

const mockedAuth = adminAuth as unknown as { getUser: jest.Mock };
const mockedDb = adminDb as unknown as { collection: jest.Mock };

function mockCaller(overrides: {
  uid?: string;
  email?: string;
  customClaims?: Record<string, unknown> | null;
  docData?: Record<string, unknown> | null;
  docExists?: boolean;
}) {
  mockedAuth.getUser.mockResolvedValue({
    uid: overrides.uid ?? "user-1",
    email: overrides.email ?? "user-1@iti.edu",
    customClaims: overrides.customClaims ?? null,
  } as any);

  const docRef = { set: jest.fn(), update: jest.fn() };
  mockedDb.collection.mockImplementation(() => ({
    doc: jest.fn(() => ({
      get: jest.fn(async () => ({
        exists: overrides.docExists ?? true,
        id: overrides.uid ?? "user-1",
        data: () => overrides.docData ?? {},
        ref: docRef,
      })),
      set: docRef.set,
      update: docRef.update,
    })),
  }));
}

describe("getCallerUser", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns null when Firebase Auth user does not exist", async () => {
    mockedAuth.getUser.mockRejectedValueOnce(
      Object.assign(new Error("not found"), { code: "auth/user-not-found" }),
    );
    const result = await getCallerUser("missing");
    expect(result).toBeNull();
  });

  it("returns null when the Firestore user profile does not exist", async () => {
    mockedAuth.getUser.mockResolvedValue({ uid: "u1", email: "a@b.com", customClaims: null } as any);
    mockedDb.collection.mockReturnValue({
      doc: jest.fn(() => ({
        get: jest.fn().mockResolvedValue({
          exists: false,
          data: () => ({}),
        }),
      })),
    });
    const result = await getCallerUser("u1");
    expect(result).toBeNull();
  });

  it("resolves role from Firebase Auth custom claims", async () => {
    mockCaller({
      uid: "principal-1",
      customClaims: { role: "PRINCIPAL" },
      docData: { role: "PRINCIPAL", status: "ACTIVE" },
    });
    const user = await getCallerUser("principal-1");
    expect(user?.role).toBe("PRINCIPAL");
    expect(user?.email).toBe("user-1@iti.edu");
  });

  it("falls back to the Firestore user document when claims are missing", async () => {
    mockCaller({ uid: "t1", customClaims: null, docData: { role: "TEACHER", status: "ACTIVE" } });
    const user = await getCallerUser("t1");
    expect(user?.role).toBe("TEACHER");
    expect(user?.status).toBe("ACTIVE");
  });

  it("returns null when no valid role can be resolved", async () => {
    mockCaller({ uid: "u1", customClaims: null, docData: { status: "ACTIVE" } });
    const user = await getCallerUser("u1");
    expect(user).toBeNull();
  });

  it("defaults status to INACTIVE when missing", async () => {
    mockCaller({ uid: "u1", customClaims: { role: "STUDENT" }, docData: { role: "STUDENT" } });
    const user = await getCallerUser("u1");
    expect(user?.status).toBe("INACTIVE");
  });
});

describe("requireRole", () => {
  it("throws unauthenticated when user is null", () => {
    expect(() => requirePrincipal(null)).toThrow("Authentication required.");
  });

  it("throws permission-denied when account is not active", () => {
    const user = { uid: "u1", email: null, role: "PRINCIPAL" as const, status: "SUSPENDED" as const };
    expect(() => requirePrincipal(user)).toThrow("Account is not active.");
  });

  it("throws permission-denied when role is not allowed", () => {
    const user = { uid: "u1", email: null, role: "TEACHER" as const, status: "ACTIVE" as const };
    expect(() => requirePrincipal(user)).toThrow("Insufficient permissions");
  });

  it("does not throw when the caller is authorized", () => {
    const user = { uid: "u1", email: null, role: "PRINCIPAL" as const, status: "ACTIVE" as const };
    expect(() => requirePrincipal(user)).not.toThrow();
    expect(() => requireTeacherOrAbove(user)).not.toThrow();
  });

  it("allows PRINCIPAL for principal checks", () => {
    const user = { uid: "p1", email: null, role: "PRINCIPAL" as const, status: "ACTIVE" as const };
    expect(() => requirePrincipal(user)).not.toThrow();
  });

  it("allows STUDENT for any-authenticated checks", () => {
    const user = { uid: "s1", email: null, role: "STUDENT" as const, status: "ACTIVE" as const };
    expect(() => requireAnyAuthenticated(user)).not.toThrow();
    expect(() => requirePrincipal(user)).toThrow();
  });
});
