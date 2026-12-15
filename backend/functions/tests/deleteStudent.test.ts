/**
 * Unit tests for the student hard-delete Cloud Function.
 * Firebase Admin SDK and authz are mocked; no production services are used.
 */

jest.mock("../src/utils/admin", () => ({
  adminAuth: { deleteUser: jest.fn() },
  adminDb: { collection: jest.fn(), batch: jest.fn() },
}));

jest.mock("../src/utils/authz", () => ({
  getCallerUser: jest.fn(),
  requirePrincipal: jest.fn(),
}));

jest.mock("../src/utils/auditLogger", () => ({
  AuditAction: { USER_DELETED: "USER_DELETED" },
  logAudit: jest.fn(async () => undefined),
}));

import { adminAuth, adminDb } from "../src/utils/admin";
import { getCallerUser, requirePrincipal } from "../src/utils/authz";
import { logAudit } from "../src/utils/auditLogger";
import { deleteStudent } from "../src/students/deleteStudent";

const mockedAuth = adminAuth as unknown as { deleteUser: jest.Mock };
const mockedDb = adminDb as unknown as { collection: jest.Mock; batch: jest.Mock };
const mockedGetCaller = getCallerUser as unknown as jest.Mock;
const mockedRequirePrincipal = requirePrincipal as unknown as jest.Mock;
const mockedLogAudit = logAudit as unknown as jest.Mock;

const deletedDocIds: string[] = [];
let batchDeleteCount = 0;
let studentExists = true;

function installDb() {
  mockedDb.batch.mockImplementation(() => ({
    delete: jest.fn((ref: { id?: string }) => {
      batchDeleteCount += 1;
      if (ref?.id) deletedDocIds.push(ref.id);
    }),
    commit: jest.fn(async () => undefined),
  }));

  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "students") {
      return {
        doc: (id: string) => ({
          get: jest.fn(async () => ({ id, exists: studentExists, data: () => ({}) })),
          delete: jest.fn(async () => {
            deletedDocIds.push(`students/${id}`);
          }),
        }),
      };
    }
    if (path === "users") {
      return {
        doc: (id: string) => ({
          delete: jest.fn(async () => {
            deletedDocIds.push(`users/${id}`);
          }),
        }),
      };
    }
    // attendance_records / device_* : docs keyed by studentUid
    return {
      where: () => ({
        get: jest.fn(async () => ({
          docs: [{ id: `${path}-1`, ref: { id: `${path}-1` } }],
        })),
      }),
    };
  });
}

const requestWith = (data: any, uid: string | null = "principal-1") => ({
  auth: uid ? { uid } : null,
  data,
});

describe("deleteStudent (hard delete)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    deletedDocIds.length = 0;
    batchDeleteCount = 0;
    studentExists = true;
    installDb();
    mockedGetCaller.mockResolvedValue({ uid: "principal-1", role: "PRINCIPAL", status: "ACTIVE" });
    mockedRequirePrincipal.mockImplementation(() => undefined);
    mockedAuth.deleteUser.mockResolvedValue(undefined);
  });

  it("rejects unauthenticated callers", async () => {
    await expect(deleteStudent.run(requestWith({ studentUid: "s1" }, null) as any)).rejects.toMatchObject({
      code: "unauthenticated",
    });
  });

  it("rejects non-principal callers", async () => {
    mockedRequirePrincipal.mockImplementation(() => {
      const err: any = new Error("Principal role required.");
      err.code = "permission-denied";
      throw err;
    });
    await expect(deleteStudent.run(requestWith({ studentUid: "s1" }) as any)).rejects.toMatchObject({
      code: "permission-denied",
    });
    expect(mockedAuth.deleteUser).not.toHaveBeenCalled();
  });

  it("rejects a missing studentUid", async () => {
    await expect(deleteStudent.run(requestWith({ studentUid: "  " }) as any)).rejects.toMatchObject({
      code: "invalid-argument",
    });
  });

  it("returns not-found when the student document does not exist", async () => {
    studentExists = false;
    await expect(deleteStudent.run(requestWith({ studentUid: "missing" }) as any)).rejects.toMatchObject({
      code: "not-found",
    });
    expect(mockedAuth.deleteUser).not.toHaveBeenCalled();
  });

  it("deletes attendance docs, student doc, user doc and the Auth account, and audits USER_DELETED", async () => {
    const result: any = await deleteStudent.run(requestWith({ studentUid: "student-1" }) as any);

    expect(result).toEqual({
      uid: "student-1",
      notice: "Student permanently deleted. All associated data removed.",
    });
    // One seeded doc per keyed collection (attendance_records, device_registrations, device_sessions)
    expect(batchDeleteCount).toBe(3);
    expect(deletedDocIds).toContain("students/student-1");
    expect(deletedDocIds).toContain("users/student-1");
    expect(mockedAuth.deleteUser).toHaveBeenCalledWith("student-1");
    expect(mockedLogAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUid: "principal-1",
        targetUid: "student-1",
        action: "USER_DELETED",
      }),
    );
  });
});
