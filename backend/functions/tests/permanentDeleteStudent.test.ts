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

// Global stores for role-specific collections (admins, principals, teachers, students)
const roleStores: Record<string, Map<string, Record<string, any>>> = {
  admins: new Map(),
  principals: new Map(),
  teachers: new Map(),
  students: new Map(),
};

let studentStore: Map<string, Record<string, any>>;

function snapshotFor(id: string, data: any) {
  return { exists: data !== undefined, id, data: () => (data === undefined ? undefined : { ...data }) };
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

function installDb(withStudent = true) {
  collectionCalls = [];
  studentStore = new Map(withStudent ? [["student-1", { ...STUDENT }]] : []);
  
  // Seed role-specific collections
  for (const key of Object.keys(roleStores)) {
    roleStores[key].clear();
  }
  roleStores.admins.set("admin-1", { uid: "admin-1", role: "ADMIN", status: "ACTIVE", email: "admin@iti.edu" });
  roleStores.principals.set("principal-1", { uid: "principal-1", role: "PRINCIPAL", status: "ACTIVE", email: "principal@iti.edu" });
  roleStores.teachers.set("teacher-1", { uid: "teacher-1", role: "TEACHER", status: "ACTIVE", email: "teacher@iti.edu" });
  roleStores.students.set("student-1", { uid: "student-1", role: "STUDENT", status: "ACTIVE", email: "student@iti.edu" });
  
  mockedDb.collection.mockImplementation((name: string) => {
    collectionCalls.push(name);
    if (name === "audit_logs") return { add: auditAddMock };
    
    // Handle "students" collection FIRST - it serves BOTH as student records (with rollNumber, tradeId)
    // AND as role-specific profiles for STUDENT role
    if (name === "students") {
      return {
        doc: (id: string) => ({
          __path: `students/${id}`,
          get: jest.fn(async () => {
            // Check student records FIRST (for resolveStudentDoc, permanentDeleteStudent)
            const studentData = studentStore.get(id);
            if (studentData) {
              return { id, exists: true, data: () => studentData };
            }
            // Fall back to role-specific store (for getCallerUser)
            const roleData = roleStores.students.get(id);
            if (roleData) {
              return { id, exists: true, data: () => roleData };
            }
            return { id, exists: false, data: () => undefined };
          }),
          delete: jest.fn(async () => {
            studentStore.delete(id);
          }),
        }),
        where: jest.fn((field: string, op: string, value: any) => ({
          limit: jest.fn(() => ({
            get: jest.fn(async () => {
              if (field === "uid" && op === "==") {
                const docs = Array.from(studentStore.entries())
                  .filter(([, data]) => data.uid === value)
                  .map(([id, data]) => snapshotFor(id, data));
                return { docs, empty: docs.length === 0, size: docs.length };
              }
              return { docs: [], empty: true, size: 0 };
            }),
          })),
        })),
      };
    }
    
    // Handle other role-specific collections (admins, principals, teachers)
    if (roleStores[name]) {
      const store = roleStores[name];
      return {
        doc: (id: string) => ({
          get: jest.fn(async () => {
            const data = store.get(id);
            return data
              ? { id, exists: true, data: () => data }
              : { id, exists: false, data: () => undefined };
          }),
        }),
      };
    }
    
    if (name === "users") {
      return {
        doc: (id: string) => ({
          get: jest.fn(async () => snapshotFor(id, undefined)),
          delete: jest.fn(async () => {}),
        }),
      };
    }
    
    return {
      doc: jest.fn((id: string) => ({
        get: jest.fn(async () => snapshotFor(id, undefined)),
        delete: jest.fn(async () => {}),
      })),
    };
  });
  
  mockedDb.batch.mockImplementation(() => ({
    delete: batchDeleteMock.mockImplementation((ref: any) => {
      // Handle both DocumentReference (with __path) and plain objects
      let coll: string | undefined;
      let id: string | undefined;
      if (ref?.__path) {
        [coll, id] = String(ref.__path).split("/");
      } else if (ref?._path?.segments) {
        // Firestore DocumentReference
        const segments = ref._path.segments;
        if (segments.length >= 2) {
          coll = segments[segments.length - 2];
          id = segments[segments.length - 1];
        }
      }
      if (coll === "students" && id) {
        studentStore.delete(id);
      }
    }),
    commit: batchCommitMock,
  }));
  
  return { students: studentStore };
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
    setCaller("caller-1", "PRINCIPAL");
    await expect(
      permanentDeleteStudent.run(requestWith({ studentUid: "student-1", rollNumber: "DEL001" }, "caller-1")),
    ).rejects.toThrow("Insufficient permissions");
    expect(mockedAuth.deleteUser).not.toHaveBeenCalled();
  });

  it("deletes students+users+Auth, audits, and never touches attendance", async () => {
    installDb();
    setCaller("admin-1", "ADMIN");
    const result = await permanentDeleteStudent.run(
      requestWith({ studentUid: "student-1", rollNumber: "DEL001" }),
    );
    expect(result.deleted).toBe(true);
    expect(result.rollNumber).toBe("DEL001");
    expect(studentStore.has("student-1")).toBe(false);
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
    installDb();
    setCaller("admin-1", "ADMIN");
    await expect(
      permanentDeleteStudent.run(requestWith({ studentUid: "student-1", rollNumber: "WRONG9" })),
    ).rejects.toThrow("does not match");
    expect(studentStore.has("student-1")).toBe(true);
    expect(mockedAuth.deleteUser).not.toHaveBeenCalled();
  });

  it("throws not-found for a missing student", async () => {
    installDb(false);
    setCaller("admin-1", "ADMIN");
    await expect(
      permanentDeleteStudent.run(requestWith({ studentUid: "nonexistent-student" })),
    ).rejects.toThrow("Student not found.");
  });

  it("reports partial failure (does not claim success) when Auth deletion fails", async () => {
    installDb();
    setCaller("admin-1", "ADMIN");
    mockedAuth.deleteUser.mockRejectedValue(
      Object.assign(new Error("backend unavailable"), { code: "auth/internal-error" }),
    );
    await expect(
      permanentDeleteStudent.run(requestWith({ studentUid: "student-1", rollNumber: "DEL001" })),
    ).rejects.toThrow("Retry the deletion to reconcile");
    expect(studentStore.has("student-1")).toBe(false);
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