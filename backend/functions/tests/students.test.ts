/** 
 * Unit tests for Student Cloud Functions. 
 * Firebase Admin SDK is mocked; no production services are used. 
 */

jest.mock("../src/utils/admin", () => ({
  adminAuth: {
    getUser: jest.fn(),
    updateUser: jest.fn(),
    createUser: jest.fn(),
    deleteUser: jest.fn(),
  },
  adminDb: {
    collection: jest.fn(),
  },
}), { virtual: true });

import { adminAuth, adminDb } from "../src/utils/admin";
import { getCallerUser, requirePrincipal } from "../src/utils/authz";
import {
  createStudent,
} from "../src/students/createStudent";
import {
  getStudent,
} from "../src/students/getStudent";
import {
  listStudents,
} from "../src/students/listStudents";
import {
  updateStudent,
} from "../src/students/updateStudent";
import {
  softDeleteStudent,
} from "../src/students/softDeleteStudent";

const mockedAuth = adminAuth as unknown as {
  getUser: jest.Mock;
  updateUser: jest.Mock;
  createUser: jest.Mock;
  deleteUser: jest.Mock;
};
const mockedDb = adminDb as unknown as { collection: jest.Mock };

const auditLogAddMock = jest.fn(async () => ({ id: "audit-1" }));
let studentsDocGetMock: jest.Mock;
let studentsDocRefMock: {
  get: jest.Mock;
  set: jest.Mock;
  update: jest.Mock;
};

function mockPrincipalCaller() {
  mockedAuth.getUser.mockResolvedValue({
    uid: "principal-1",
    email: "principal@iti.edu",
    customClaims: { role: "PRINCIPAL" },
  } as any);

  studentsDocGetMock = jest.fn().mockResolvedValue({
    exists: true,
    id: "student-1",
    data: () => ({
      uid: "student-1",
      name: "Test Student",
      email: "student@iti.edu",
      rollNumber: "S1234",
      tradeId: "TRADE1",
      batchId: "BATCH1",
      status: "ACTIVE",
      deviceUserId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }),
  });

  studentsDocRefMock = {
    get: jest.fn().mockResolvedValue({
      exists: true,
      id: "student-1",
      data: () => ({
        uid: "student-1",
        name: "Test Student",
        email: "student@iti.edu",
        rollNumber: "S1234",
        tradeId: "TRADE1",
        batchId: "BATCH1",
        status: "ACTIVE",
        deviceUserId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    }),
    set: jest.fn().mockResolvedValue(undefined),
    update: jest.fn().mockResolvedValue(undefined),
  };

  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "students") {
      return {
        doc: jest.fn((id: string) => studentsDocRefMock),
        get: studentsDocGetMock,
      };
    }
    if (path === "trades") {
      return {
        doc: jest.fn((id: string) => ({
          get: jest.fn(async () => ({
            exists: true,
            data: () => ({
              id: "TRADE1",
              code: "T1",
              name: "Trade 1",
              fullName: "Trade One",
              level: "Level 1",
              capacity: 30,
              status: "ACTIVE",
            }),
          })),
        })),
        collection: jest.fn().mockReturnValue({
          get: jest.fn(async () => ({
            docs: [{ data: () => ({ }) }],
          })),
        }),
      };
    }
    if (path === "batches") {
      return {
        doc: jest.fn((id: string) => ({
          get: jest.fn(async () => ({
            exists: true,
            data: () => ({
              id: "BATCH1",
              name: "Batch 1",
              tradeId: "TRADE1",
              academicYear: "2024",
              status: "ACTIVE",
            ),
          })),
        })),
        collection: jest.fn().mockReturnValue({
          get: jest.fn(async () => ({
            docs: [{ data: () => ({ }) }],
          })),
        }),
      };
    }
    if (path === "teacher_assignments") {
      return {
        doc: jest.fn(),
        get: jest.fn(),
        where: jest.fn().mockReturnValue(this),
      };
    }
    return { doc: jest.fn(), get: jest.fn() };
  };
}

function requestWith(data: any, authUid: string | null = "principal-1") {
  return { auth: authUid == null ? null : { uid: authUid }, data } as any;
}

beforeEach(() => {
  jest.clearAllMocks();
  auditLogAddMock.mockClear();
  studentsDocRefMock.set.mockClear();
  studentsDocRefMock.update.mockClear();
});

describe("Students - Cloud Functions", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("createStudent", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        createStudent.run(requestWith({ rollNumber: "S1234", tradeId: "TRADE1", batchId: "BATCH1" }, null))
      ).rejects.toThrow("Authentication required.");
    });

    it("rejects non-principal callers", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "t@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      await expect(
        createStudent.run(requestWith({ rollNumber: "S1234", tradeId: "TRADE1", batchId: "BATCH1" }))
      ).rejects.toThrow("Insufficient permissions");
    });

    it("creates student successfully with PRINCIPAL", async () => {
      mockPrincipalCaller();
      const result = await createStudent.run(
        requestWith({
          studentUid: "student-1",
          rollNumber: "S1234",
          tradeId: "TRADE1",
          batchId: "BATCH1",
          status: "ACTIVE",
        })
      );

      expect(result.uid).toBe("student-1");
      expect(result.rollNumber).toBe("S1234");
      expect(result.status).toBe("ACTIVE");
      expect(auditLogAddMock).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "USER_CREATED",
          targetUid: "student-1",
        })
      );
    });
  });

  describe("getStudent", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        getStudent.run(requestWith({ studentUid: "student-1" }, null))
      ).rejects.toThrow("Authentication required.");
    });

    it("allows STUDENT to read own record", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "student-1",
        email: "student@iti.edu",
        customClaims: { role: "STUDENT" },
      } as any);
      const result = await getStudent.run(requestWith({ studentUid: "student-1" }, "student-1"));
      expect(result.uid).toBe("student-1");
      expect(result.role).toBe("STUDENT");
    });

    it "allows TEACHER to read students within assigned trade/batch", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "teacher@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      const result = await getStudent.run(requestWith({ studentUid: "student-1" }, "teacher-1"));
      expect(result.uid).toBe("student-1");
    });

    it("rejects STUDENT reading another student's record", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "student-2",
        email: "student2@iti.edu",
        customClaims: { role: "STUDENT" },
      } as any);
      await expect(
        getStudent.run(requestWith({ studentUid: "student-1" }, "student-2"))
      ).rejects.toThrow("Students may read only their own records.");
    });

    it "allows PRINCIPAL to read all students", async () => {
      mockPrincipalCaller();
      const result = await getStudent.run(requestWith({ studentUid: "student-1" }, "principal-1"));
      expect(result.uid).toBe("student-1");
    });
  });

  describe("listStudents", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        listStudents.run(requestWith({ }))
      ).rejects.toThrow("Authentication required.");
    });

    it("allows PRINCIPAL to see all students with filters", async () => {
      const result = await listStudents.run(
        requestWith({
          tradeId: "TRADE1",
          batchId: "BATCH1",
          status: "ACTIVE",
          pageSize: 20,
        })
      );
      expect(result.students).toBeDefined();
    });

    it "allows TEACHER to see students within assigned trade/batch", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "teacher@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      const result = await listStudents.run(
        requestWith({
          tradeId: "TRADE1",
        })
      );
      expect(result.students).toBeDefined();
    });

    it "allows STUDENT to see only own record", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "student-1",
        email: "student@iti.edu",
        customClaims: { role: "STUDENT" },
      } as any);
      const result = await listStudents.run(requestWith({}));
      expect(result.students).toBeDefined();
      expect(result.total).toBe(1);
    });
  });

  describe("updateStudent", () => {
    beforeEach(() => {
      studentsDocGetMock = jest.fn().mockResolvedValue({
        exists: true,
        id: "student-1",
        data: () => ({
          uid: "student-1",
          name: "Test Student",
          email: "student@iti.edu",
          rollNumber: "S1234",
          tradeId: "TRADE1",
          batchId: "BATCH1",
          status: "ACTIVE",
          deviceUserId: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      });
    });

    it("rejects unauthenticated requests", async () => {
      await expect(
        updateStudent.run(requestWith({ studentUid: "student-1" }, null))
      ).rejects.toThrow("Authentication required.");
    });

    it("allows PRINCIPAL to update student", async () => {
      const result = await updateStudent.run(
        requestWith({
          studentUid: "student-1",
          tradeId: "TRADE1",
          status: "INACTIVE",
        })
      );
      expect(result.uid).toBe("student-1");
      expect(result.status).toBe("INACTIVE");
    });

    it "allows TEACHER to update students in assigned trade/batch", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "teacher@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      const result = await updateStudent.run(
        requestWith({
          studentUid: "student-1",
          status: "INACTIVE",
        })
      );
      expect(result.uid).toBe("student-1");
    });

    it "allows STUDENT to update own record only", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "student-1",
        email: "student@iti.edu",
        customClaims: { role: "STUDENT" },
      } as any);
      const result = await updateStudent.run(
        requestWith({
          studentUid: "student-1",
          rollNumber: "S5678",
        })
      );
      expect(result.uid).toBe("student-1");
    });

    it "rejects STUDENT updating another student's record", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "student-2",
        email: "student2@iti.edu",
        customClaims: { role: "STUDENT" },
      } as any);
      await expect(
        updateStudent.run(requestWith({ studentUid: "student-1", rollNumber: "S5678" }, "student-2"))
      ).rejects.toThrow("Students may update only their own records.");
    });

    it "validates roll number uniqueness", async () => {
      studentsDocGetMock = jest.fn().mockResolvedValue({
        exists: true,
        id: "student-2",
        data: () => ({
          uid: "student-2",
          rollNumber: "S1234",
        }),
      });

      await expect(
        updateStudent.run(
          requestWith({
            studentUid: "student-1",
            rollNumber: "S1234", // duplicate
          })
        )
      ).rejects.toThrow("A student with roll number S1234 already exists.");
    });
  });

  describe("softDeleteStudent", () => {
    beforeEach(() => {
      studentsDocGetMock = jest.fn().mockResolvedValue({
        exists: true,
        id: "student-1",
        data: () => ({
          uid: "student-1",
          name: "Test Student",
          email: "student@iti.edu",
          rollNumber: "S1234",
          tradeId: "TRADE1",
          batchId: "BATCH1",
          status: "ACTIVE",
          deviceUserId: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      });
    });

    it("rejects unauthenticated requests", async () => {
      await expect(
        softDeleteStudent.run(requestWith({ studentUid: "student-1" }, null))
      ).rejects.toThrow("Authentication required.");
    });

    it "allows PRINCIPAL to soft-delete student", async () => {
      mockPrincipalCaller();
      const result = await softDeleteStudent.run(
        requestWith({ studentUid: "student-1" })
      );
      expect(result.uid).toBe("student-1");
      expect(result.status).toBe("INACTIVE");
      expect(mockedAuth.updateUser).toHaveBeenCalledWith("student-1", { disabled: true });
    });

    it "disables Auth account on soft delete", async () => {
      mockPrincipalCaller();
      const result = await softDeleteStudent.run(requestWith({ studentUid: "student-1" }));
      expect(mockedAuth.updateUser).toHaveBeenCalledWith("student-1", { disabled: true });
      expect(result.status).toBe("INACTIVE");
    });
  });
});