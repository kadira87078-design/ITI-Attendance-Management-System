/**
 * Unit tests for iot/validateStudentCard.ts.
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

import { validateStudentCard } from "../src/iot/validateStudentCard";
import { adminAuth, adminDb } from "../src/utils/admin";

const mockedAuth = adminAuth as unknown as { getUser: jest.Mock };
const mockedDb = adminDb as unknown as { collection: jest.Mock };

const auditAddMock = jest.fn(async () => ({ id: "audit-1" }));

function mockCaller(role: "PRINCIPAL" | "TEACHER" | "STUDENT") {
  mockedAuth.getUser.mockResolvedValue({
    uid: "caller-1",
    email: "caller@iti.edu",
    customClaims: { role },
  } as any);
  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "audit_logs") {
      return { add: auditAddMock };
    }
    return {
      doc: jest.fn((uid: string) => ({
        get: jest.fn(async () => ({
          exists: true,
          id: uid,
          data: () => ({ role, status: "ACTIVE", email: "caller@iti.edu" }),
          ref: { set: jest.fn(), update: jest.fn() },
        })),
      })),
    };
  });
}

function mockCardQuery(found: boolean, studentData: Record<string, unknown> = {}) {
  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "audit_logs") {
      return { add: auditAddMock };
    }
    return {
      where: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      doc: jest.fn((uid: string) => ({
        get: jest.fn(async () => ({
          exists: true,
          id: uid,
          data: () => ({ role: "TEACHER", status: "ACTIVE", email: "caller@iti.edu" }),
        })),
      })),
      get: jest.fn(async () => {
        const docs = found ? [{ id: "student-1", data: () => studentData }] : [];
        return { docs, empty: docs.length === 0 };
      }),
    };
  });
}

function requestWith(data: any, authUid: string | null = "caller-1") {
  return { auth: authUid == null ? null : { uid: authUid }, data } as any;
}

describe("validateStudentCard", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    auditAddMock.mockClear();
    mockCaller("TEACHER");
  });

  it("rejects unauthenticated requests", async () => {
    await expect(
      validateStudentCard.run(requestWith({ cardUid: "card-1" }, null)),
    ).rejects.toThrow("Authentication required.");
  });

  it("rejects callers without IoT read permission", async () => {
    mockCaller("STUDENT");
    await expect(
      validateStudentCard.run(requestWith({ cardUid: "card-1" })),
    ).rejects.toThrow("Insufficient permissions");
  });

  it("rejects missing card UID", async () => {
    await expect(
      validateStudentCard.run(requestWith({ cardUid: "" })),
    ).rejects.toThrow("Card UID is required");
  });

  it("returns valid: false when no student owns the card", async () => {
    mockCardQuery(false);
    const result = await validateStudentCard.run(requestWith({ cardUid: "unknown-card" }));
    expect(result.valid).toBe(false);
    expect(result.studentUid).toBeUndefined();
  });

  it("returns valid: false when the student is inactive", async () => {
    mockCardQuery(true, { name: "Inactive Student", status: "INACTIVE", email: "i@iti.edu" });
    const result = await validateStudentCard.run(requestWith({ cardUid: "card-1" }));
    expect(result.valid).toBe(false);
  });

  it("returns student info when the card is valid and the student is active", async () => {
    mockCardQuery(true, {
      name: "Active Student",
      status: "ACTIVE",
      email: "s@iti.edu",
      classGroupId: "cg-1",
    });
    const result = await validateStudentCard.run(requestWith({ cardUid: "card-1" }));
    expect(result.valid).toBe(true);
    expect(result.studentUid).toBe("student-1");
    expect(result.name).toBe("Active Student");
    expect(result.email).toBe("s@iti.edu");
    expect(result.classGroupId).toBe("cg-1");
    expect(auditAddMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: "DEVICE_AUTHENTICATED", details: expect.objectContaining({ result: "CARD_VALID" }) }),
    );
  });
});