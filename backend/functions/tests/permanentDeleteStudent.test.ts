/**
 * Unit tests for permanentDeleteStudent (Cloud Functions mirror).
 * Firebase Admin SDK is mocked; no production services are used.
 * Historical attendance preservation is a hard requirement: the handler
 * must never touch attendance_records.
 */
jest.mock("../src/utils/admin", () => ({
  adminAuth: {
    getUser: jest.fn(),
    deleteUser: jest.fn(),
  },
  adminDb: {
    collection: jest.fn(),
    batch: jest.fn(),
  },
}));

import assert from "assert";
import { adminAuth, adminDb } from "../src/utils/admin";
import {
  permanentDeleteStudent,
  planStudentPermanentDeletion,
  removeStudentAuthUser,
} from "../src/students/permanentDeleteStudent";

const mockedAuth = adminAuth as unknown as {
  getUser: jest.Mock;
  deleteUser: jest.Mock;
};
const mockedDb = adminDb as unknown as {
  collection: jest.Mock;
  batch: jest.Mock;
};

const auditAddMock = jest.fn(async () => ({ id: "audit-1" }));
const batchDeleteMock = jest.fn();
const batchCommitMock = jest.fn(async () => undefined);
let collectionCalls: string[] = [];

const STUDENT = {
  uid: "student-1",
  name: "Del Student",
  rollNumber: "DEL001",
  tradeId: "FITS",
  batchId: "BATCH1",
  status: "ACTIVE",
};

function snapshotFor(id: string, data: any) {
  return { exists: data !== undefined, id, data: () => (data === undefined ? undefined : { ...data }) };
}

let callerProfile: { uid: string; role: string } = { uid: "admin-1", role: "ADMIN" };

function mockCaller(role: string) {
  callerProfile = { uid: role === "ADMIN" ? "admin-1" : "caller-1", role };
  mockedAuth.getUser.mockResolvedValue({
    uid: callerProfile.uid,
    email: "caller@iti.edu",
    customClaims: { role },
  } as any);
}

function installDb(withStudent = true) {
  collectionCalls = [];
  const stores: Record<string, Map<string, any>> = {
    students: new Map(withStudent ? [["student-1", { ...STUDENT }]] : []),
    users: new Map(withStudent ? [["student-1", { uid: "student-1", role: "STUDENT", status: "ACTIVE", rollNumber: "DEL001" }]] : []),
  };
  mockedDb.collection.mockImplementation((name: string) => {
    collectionCalls.push(name);
    if (name === "audit_logs") return { add: auditAddMock };
    const store = stores[name] || new Map();
    return {
      doc: jest.fn((id: string) => ({
        __path: `${name}/${id}`,
        get: jest.fn(async () => {
          if (name === "users" && id === callerProfile.uid) {
            return snapshotFor(id, {
              uid: id,
              role: callerProfile.role,
              status: "ACTIVE",
              email: "caller@iti.edu",
            });
          }
          return snapshotFor(id, store.get(id));
        }),
        delete: jest.fn(async () => {
          store.delete(id);
        }),
      })),
    };
  });
  mockedDb.batch.mockImplementation(() => ({
    delete: batchDeleteMock.mockImplementation((ref: any) => {
      const [coll, id] = String(ref.__path).split("/");
      stores[coll]?.delete(id);
    }),
    commit: batchCommitMock,
  }));
  return stores;
}

function requestWith(data: any, authUid: string | null = "admin-1") {
  return { auth: authUid == null ? null : { uid: authUid }, data } as any;
}

beforeEach(() => {
  jest.clearAllMocks();
  auditAddMock.mockClear();
  batchDeleteMock.mockClear();
  batchCommitMock.mockClear();
  mockedAuth.deleteUser.mockResolvedValue(undefined);
});

describe("permanentDeleteStudent", () => {
  it("rejects unauthenticated requests", async () => {
    installDb();
    await expect(permanentDeleteStudent.run(requestWith({}, null))).rejects.toThrow(
      "Authentication required.",
    );
  });

  it("rejects non-admin callers (principal/teacher cannot delete)", async () => {
    installDb();
    mockCaller("PRINCIPAL");
    await expect(
      permanentDeleteStudent.run(requestWith({ studentUid: "student-1", rollNumber: "DEL001" }, "caller-1")),
    ).rejects.toThrow("Insufficient permissions");
    expect(mockedAuth.deleteUser).not.toHaveBeenCalled();
  });

  it("deletes students+users+Auth, audits, and never touches attendance", async () => {
    const stores = installDb();
    mockCaller("ADMIN");
    const result = await permanentDeleteStudent.run(
      requestWith({ studentUid: "student-1", rollNumber: "DEL001" }),
    );
    expect(result.deleted).toBe(true);
    expect(result.rollNumber).toBe("DEL001");
    expect(stores.students.has("student-1")).toBe(false);
    expect(stores.users.has("student-1")).toBe(false);
    expect(mockedAuth.deleteUser).toHaveBeenCalledWith("student-1");
    expect(collectionCalls).not.toContain("attendance_records");
    expect(auditAddMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "STUDENT_DELETED",
        actorUid: "admin-1",
        targetUid: "student-1",
        details: expect.objectContaining({ rollNumber: "DEL001", studentUid: "student-1" }),
      }),
    );
  });

  it("refuses deletion on roll-number mismatch and deletes nothing", async () => {
    const stores = installDb();
    mockCaller("ADMIN");
    await expect(
      permanentDeleteStudent.run(requestWith({ studentUid: "student-1", rollNumber: "WRONG9" })),
    ).rejects.toThrow("does not match");
    expect(stores.students.has("student-1")).toBe(true);
    expect(mockedAuth.deleteUser).not.toHaveBeenCalled();
  });

  it("throws not-found for a missing student", async () => {
    installDb(false);
    mockCaller("ADMIN");
    await expect(
      permanentDeleteStudent.run(requestWith({ studentUid: "student-1" })),
    ).rejects.toThrow("Student not found.");
  });

  it("reports partial failure (does not claim success) when Auth deletion fails", async () => {
    const stores = installDb();
    mockCaller("ADMIN");
    mockedAuth.deleteUser.mockRejectedValue(
      Object.assign(new Error("backend unavailable"), { code: "auth/internal-error" }),
    );
    await expect(
      permanentDeleteStudent.run(requestWith({ studentUid: "student-1", rollNumber: "DEL001" })),
    ).rejects.toThrow("Retry the deletion to reconcile");
    expect(stores.students.has("student-1")).toBe(false);
    expect(auditAddMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "STUDENT_DELETED",
        details: expect.objectContaining({ partialFailure: "AUTH_DELETE_FAILED" }),
      }),
    );
  });
});

describe("planStudentPermanentDeletion / removeStudentAuthUser", () => {
  it("plans only students+users (never attendance)", () => {
    const plan = planStudentPermanentDeletion({
      studentExists: true,
      userExists: true,
      rollNumber: "DEL001",
      expectedRollNumber: "del001",
    });
    assert.deepEqual(plan.collectionsToDelete, ["students", "users"]);
  });

  it("tolerates auth/user-not-found but propagates other failures", async () => {
    const gone = {
      deleteUser: async () => {
        throw Object.assign(new Error("no user"), { code: "auth/user-not-found" });
      },
    };
    await expect(removeStudentAuthUser(gone, "u1")).resolves.toEqual({ alreadyGone: true });
    const boom = {
      deleteUser: async () => {
        throw Object.assign(new Error("boom"), { code: "auth/internal-error" });
      },
    };
    await expect(removeStudentAuthUser(boom, "u1")).rejects.toThrow("boom");
  });
});
