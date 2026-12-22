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
  }
}));

import { adminAuth, adminDb } from "../src/utils/admin";
import {
  getCallerUser,
  requirePrincipal,
  requireTeacherOrAbove,
  requireAnyAuthenticated,
} from "../src/utils/authz";

const mockedAuth = adminAuth as unknown as { getUser: jest.Mock };
const mockedDb = adminDb as unknown as { collection: jest.Mock };

// Mock data stores for each role-specific collection
const mockCollections: Record<string, Map<string, { exists: boolean; data: Record<string, unknown> }>> = {
  admins: new Map(),
  principals: new Map(),
  teachers: new Map(),
  students: new Map(),
};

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