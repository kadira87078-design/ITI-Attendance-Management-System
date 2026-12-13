/**  * Unit tests for Subject Cloud Functions.  * Firebase Admin SDK is mocked; no production services are used.  */ jest.mock(
  "../src/utils/admin",
  () => ({
    adminAuth: {
      getUser: jest.fn(),
      updateUser: jest.fn(),
      createUser: jest.fn(),
      deleteUser: jest.fn(),
    },
    adminDb: { collection: jest.fn() },
  }),
);
import { adminAuth, adminDb } from "../src/utils/admin";
import { getCallerUser, requirePrincipal } from "../src/utils/authz";
import {
  createSubject,
  listSubjects,
  updateSubject,
  deactivateSubject,
} from "../src/subjects";
const mockedAuth = adminAuth as unknown as {
  getUser: jest.Mock;
  updateUser: jest.Mock;
  createUser: jest.Mock;
  deleteUser: jest.Mock;
};
const mockedDb = adminDb as unknown as { collection: jest.Mock };
const auditLogAddMock = jest.fn(async () => ({ id: "audit-1" }));
interface MockDoc {
  id: string;
  data: () => Record<string, unknown>;
}
interface MockQuery {
  where: jest.Mock;
  get: jest.Mock;
}
function makeSnapshot(docs: MockDoc[]) {
  return {
    empty: docs.length === 0,
    docs,
    forEach: (callback: (doc: MockDoc) => void) => docs.forEach(callback),
  };
}
let subjectData: Record<string, unknown>;
let subjectsDocGetMock: jest.Mock;
let subjectsDocRefMock: { get: jest.Mock; set: jest.Mock; update: jest.Mock } = {
  get: jest.fn(),
  set: jest.fn(),
  update: jest.fn(),
};
function mockPrincipalCaller() {
  mockedAuth.getUser.mockResolvedValue({
    uid: "principal-1",
    email: "principal@iti.edu",
    customClaims: { role: "PRINCIPAL" },
  } as any);
  subjectData = {
    id: "SUBJECT1",
    code: "S1",
    name: "Mathematics",
    tradeId: "TRADE1",
    classBatchId: "BATCH1",
    level: "Level 1",
    status: "ACTIVE",
  };
  const subjectSnapshot = () => ({
    exists: true,
    id: "SUBJECT1",
    data: () => ({ ...subjectData }),
  });
  const subjectDocs = (): MockDoc[] => [
    { id: "SUBJECT1", data: () => ({ ...subjectData }) },
  ];
  subjectsDocGetMock = jest.fn(async () => makeSnapshot(subjectDocs()));
  subjectsDocRefMock = {
    get: jest.fn(async () => subjectSnapshot()),
    set: jest.fn(async (data: Record<string, unknown>) => {
      subjectData = { ...data, id: "SUBJECT1" };
    }),
    update: jest.fn(async (data: Record<string, unknown>) => {
      subjectData = { ...subjectData, ...data };
    }),
  };
  const subjectQuery: MockQuery = {
    where: jest.fn((field: string) => {
      // The duplicate-code check should find no existing subject.
      if (field === "code") {
        return { get: jest.fn(async () => makeSnapshot([])) };
      }
      return subjectQuery;
    }),
    get: subjectsDocGetMock,
  };
  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "subjects") {
      return {
        doc: jest.fn((id: string) => subjectsDocRefMock),
        get: subjectsDocGetMock,
        where: subjectQuery.where,
      };
    }
    if (path === "teacher_assignments") {
      return {
        where: jest.fn(() => ({
          get: jest.fn(async () =>
            makeSnapshot([
              {
                id: "trade_teacher-1_TRADE1",
                data: () => ({ teacherUid: "teacher-1", tradeId: "TRADE1" }),
              },
            ]),
          ),
        })),
      };
    }
    if (path === "audit_logs") {
      return { add: auditLogAddMock };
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
        collection: jest
          .fn()
          .mockReturnValue({
            get: jest.fn(async () => ({ docs: [{ data: () => ({}) }] })),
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
            }),
          })),
        })),
        collection: jest
          .fn()
          .mockReturnValue({
            get: jest.fn(async () => ({ docs: [{ data: () => ({}) }] })),
          }),
      };
    }
    if (path === "users") {
      return {
        doc: jest.fn((id: string) => ({
          get: jest.fn(async () => ({
            exists: true,
            id,
            data: () => ({
              uid: id,
              role: "STUDENT",
              status: "ACTIVE",
              tradeId: null,
              batchId: null,
              cardId: null,
            }),
          })),
        })),
        get: jest.fn(async () => ({
          exists: true,
          id: "users-doc-id",
          data: () => ({
            uid: "users-doc-id",
            role: "STUDENT",
            status: "ACTIVE",
            tradeId: null,
            batchId: null,
            cardId: null,
          }),
        })),
      };
    }
    return { doc: jest.fn(), get: jest.fn() };
  });
}
function requestWith(data: any, authUid: string | null = "principal-1") {
  return { auth: authUid == null ? null : { uid: authUid }, data } as any;
}
beforeEach(() => {
  jest.clearAllMocks();
  mockPrincipalCaller();
  subjectsDocRefMock?.set.mockClear();
});
describe("Subjects - Cloud Functions", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });
  describe("createSubject", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(createSubject.run(requestWith({}, null))).rejects.toThrow(
        "Authentication required.",
      );
    });
    it("rejects non-principal callers", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "t@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      await expect(createSubject.run(requestWith({}, "teacher-1"))).rejects.toThrow(
        "Insufficient permissions",
      );
    });
    it("creates subject successfully with PRINCIPAL", async () => {
      mockPrincipalCaller();
      const result = await createSubject.run(
        requestWith({
          code: "SUBJECT1",
          name: "Mathematics",
          tradeId: "TRADE1",
          classBatchId: "BATCH1",
          level: "Level 1",
        }),
      );
      expect(result.id).toBe("SUBJECT1");
      expect(result.name).toBe("Mathematics");
    });
    it("rejects missing subject code", async () => {
      await expect(createSubject.run(requestWith({}))).rejects.toThrow(
        "Subject code is required.",
      );
    });
  });
  describe("listSubjects", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(listSubjects.run(requestWith({}, null))).rejects.toThrow(
        "Authentication required.",
      );
    });
    it("allows PRINCIPAL to see all subjects with trade filtering", async () => {
      const result = await listSubjects.run(requestWith({ tradeId: "TRADE1" }));
      expect(result.subjects).toBeDefined();
    });
    it("allows TEACHER to see subjects in assigned trades", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "teacher@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      const result = await listSubjects.run(
        requestWith({ tradeId: "TRADE1" }, "teacher-1"),
      );
      expect(result.subjects).toBeDefined();
    });
    it("blocks STUDENT from listing subjects", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "student-1",
        email: "student@iti.edu",
        customClaims: { role: "STUDENT" },
      } as any);
      await expect(listSubjects.run(requestWith({}, "student-1"))).rejects.toThrow(
        "Students cannot list subjects.",
      );
    });
  });
  describe("updateSubject", () => {
    beforeEach(() => {
      subjectsDocGetMock = jest
        .fn()
        .mockResolvedValue({
          exists: true,
          id: "SUBJECT1",
          data: () => ({
            id: "SUBJECT1",
            code: "S1",
            name: "Mathematics",
            tradeId: "TRADE1",
            classBatchId: "BATCH1",
            level: "Level 1",
            status: "ACTIVE",
          }),
        });
    });
    it("rejects unauthenticated requests", async () => {
      await expect(
        updateSubject.run(requestWith({ subjectId: "SUBJECT1" }, null)),
      ).rejects.toThrow("Authentication required.");
    });
    it("allows PRINCIPAL to update subject", async () => {
      const result = await updateSubject.run(
        requestWith({
          subjectId: "SUBJECT1",
          name: "Updated Mathematics",
          status: "INACTIVE",
        }),
      );
      expect(result.name).toBe("Updated Mathematics");
      expect(result.status).toBe("INACTIVE");
    });
    it("blocks non-PRINCIPAL from updating subjects", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "teacher@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      await expect(
        updateSubject.run(requestWith({ subjectId: "SUBJECT1" }, "teacher-1")),
      ).rejects.toThrow("Insufficient permissions");
    });
    it("validates status value", async () => {
      await expect(
        updateSubject.run(
          requestWith({ subjectId: "SUBJECT1", status: "INVALID" }),
        ),
      ).rejects.toThrow("Invalid status");
    });
  });
  describe("deactivateSubject", () => {
    beforeEach(() => {
      subjectsDocGetMock = jest
        .fn()
        .mockResolvedValue({
          exists: true,
          id: "SUBJECT1",
          data: () => ({
            id: "SUBJECT1",
            code: "S1",
            name: "Mathematics",
            tradeId: "TRADE1",
            classBatchId: "BATCH1",
            level: "Level 1",
            status: "ACTIVE",
          }),
        });
    });
    it("rejects unauthenticated requests", async () => {
      await expect(
        deactivateSubject.run(requestWith({ subjectId: "SUBJECT1" }, null)),
      ).rejects.toThrow("Authentication required.");
    });
    it("allows PRINCIPAL to deactivate subject", async () => {
      mockPrincipalCaller();
      const result = await deactivateSubject.run(
        requestWith({ subjectId: "SUBJECT1" }),
      );
      expect(result.status).toBe("INACTIVE");
      expect(result.id).toBe("SUBJECT1");
    });
    it("blocks non-PRINCIPAL from deactivating subjects", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "teacher@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      await expect(
        deactivateSubject.run(requestWith({ subjectId: "SUBJECT1" }, "teacher-1")),
      ).rejects.toThrow("Insufficient permissions");
    });
    it("sets status to INACTIVE", async () => {
      mockPrincipalCaller();
      const result = await deactivateSubject.run(
        requestWith({ subjectId: "SUBJECT1" }),
      );
      expect(result.status).toBe("INACTIVE");
    });
  });
});
