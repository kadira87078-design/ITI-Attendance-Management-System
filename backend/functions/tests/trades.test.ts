/**
 * Unit tests for Trade Cloud Functions.
 * Firebase Admin SDK is mocked; no production services are used.
 */

jest.mock(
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

import type { CallableRequest } from "firebase-functions/v2/https";
import { adminAuth, adminDb } from "../src/utils/admin";
import { createTrade, listTrades, updateTrade } from "../src/trades";

const mockedAuth = adminAuth as unknown as {
  getUser: jest.Mock;
  updateUser: jest.Mock;
  createUser: jest.Mock;
  deleteUser: jest.Mock;
};
const mockedDb = adminDb as unknown as { collection: jest.Mock };

type AuditEntry = {
  actorUid: string;
  targetUid: string | null;
  action: string;
  details?: Record<string, unknown>;
};
const auditLogAddMock = jest.fn<Promise<{ id: string }>, [AuditEntry]>(
  async () => ({ id: "audit-1" }),
);

type FakeDocSnapshot = {
  exists: boolean;
  id: string;
  data: () => Record<string, unknown>;
};

type FakeQuerySnapshot = {
  empty: boolean;
  size: number;
  docs: FakeDocSnapshot[];
  forEach: (callback: (doc: FakeDocSnapshot) => void) => void;
};

function docSnapshot(id: string, data: Record<string, unknown>): FakeDocSnapshot {
  return { exists: true, id, data: () => data };
}

function querySnapshot(docs: FakeDocSnapshot[]): FakeQuerySnapshot {
  return {
    empty: docs.length === 0,
    size: docs.length,
    docs,
    forEach: (callback) => docs.forEach(callback),
  };
}

const DEFAULT_TRADE: Record<string, unknown> = {
  id: "TRADE1",
  code: "T1",
  name: "Trade One",
  fullName: "Trade Number One",
  level: "Level 1",
  capacity: 30,
  status: "ACTIVE",
};

// Global stores for role-specific collections (admins, principals, teachers, students)
const roleStores: Record<string, Map<string, Record<string, any>>> = {
  admins: new Map(),
  principals: new Map(),
  teachers: new Map(),
  students: new Map(),
};

let tradesDocData: Record<string, unknown>;
let tradesListDocs: FakeDocSnapshot[];
let tradeCodeMatches: FakeDocSnapshot[];
let legacyTradeCodeMatches: FakeDocSnapshot[];
let studentDocs: FakeDocSnapshot[];
let tradesDocRefMock: {
  get: jest.Mock;
  set: jest.Mock;
  update: jest.Mock;
};

function makeTradeDocRef() {
  return {
    get: jest.fn(async () => ({
      exists: true,
      id: "TRADE1",
      data: () => ({ ...tradesDocData }),
    })),
    set: jest.fn(async (data: Record<string, unknown>) => {
      tradesDocData = { ...data };
    }),
    update: jest.fn(async (data: Record<string, unknown>) => {
      tradesDocData = { ...tradesDocData, ...data };
    }),
  };
}

function makeTradesCollection() {
  const query: Record<string, any> = {
    get: jest.fn(async () => querySnapshot(tradesListDocs)),
  };
  query.where = jest.fn((field: string) => {
    if (field === "code") {
      return {
        get: jest.fn(async () => querySnapshot(tradeCodeMatches)),
      };
    }
    return {
      get: jest.fn(async () => querySnapshot(tradesListDocs)),
    };
  });
  query.doc = jest.fn(() => tradesDocRefMock);
  return query;
}

function setCaller(uid: string, role: string, status: string = "ACTIVE") {
  mockedAuth.getUser.mockResolvedValue({
    uid,
    email: `${uid}@iti.edu`,
    customClaims: { role },
  } as any);
  
  // Also seed the role-specific collection for getCallerUser to find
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

function installDb() {
  mockedDb.collection.mockImplementation((path: string) => {
    // Handle "students" collection FIRST - it serves BOTH as student records (with tradeId queries)
    // AND as role-specific profiles for STUDENT role
    if (path === "students") {
      return {
        doc: (id: string) => ({
          get: jest.fn(async () => {
            // Check role-specific store first (for getCallerUser)
            const roleData = roleStores.students.get(id);
            if (roleData) {
              return { id, exists: true, data: () => roleData };
            }
            // Fall back to student records (for enrollment counting)
            const studentDoc = studentDocs.find((d) => d.id === id);
            return studentDoc
              ? { id, exists: true, data: () => studentDoc.data() }
              : { id, exists: false, data: () => undefined };
          }),
        }),
        where: jest.fn((field: string, op: string, value: any) => ({
          get: jest.fn(async () => {
            if (field === "tradeId") {
              let docs: FakeDocSnapshot[];
              if (op === "in" && Array.isArray(value)) {
                docs = studentDocs
                  .filter((doc) => value.includes(doc.data().tradeId))
                  .map((doc) => docSnapshot(doc.id, doc.data()));
              } else if (op === "==") {
                docs = studentDocs
                  .filter((doc) => doc.data().tradeId === value)
                  .map((doc) => docSnapshot(doc.id, doc.data()));
              } else {
                docs = [];
              }
              return querySnapshot(docs);
            }
            if (field === "uid" && op === "==") {
              // resolveStudentDoc queries by uid
              const roleData = roleStores.students.get(value);
              if (roleData) {
                return querySnapshot([docSnapshot(value, roleData)]);
              }
              // Also check studentDocs for uid field
              const studentDoc = studentDocs.find((doc) => doc.data().uid === value);
              if (studentDoc) {
                return querySnapshot([docSnapshot(studentDoc.id, studentDoc.data())]);
              }
              return querySnapshot([]);
            }
            return querySnapshot([]);
          }),
        })),
        get: jest.fn(async () => querySnapshot(studentDocs)),
      };
    }
    // Handle other role-specific collections (admins, principals, teachers)
    if (roleStores[path]) {
      const store = roleStores[path];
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
    if (path === "trades") {
      return makeTradesCollection();
    }
    if (path === "Trades") {
      // Legacy capital collection (Phase 2 compat): empty unless a test
      // seeds legacyTradeCodeMatches.
      return {
        where: jest.fn(() => ({
          get: jest.fn(async () => querySnapshot(legacyTradeCodeMatches)),
        })),
        doc: jest.fn(() => ({
          get: jest.fn(async () => ({ exists: false, data: () => undefined })),
        })),
        get: jest.fn(async () => querySnapshot([])),
      };
    }
    if (path === "audit_logs") {
      return { add: auditLogAddMock };
    }
    return { doc: jest.fn(), get: jest.fn() };
  });
}

function requestWith(data: any, authUid: string | null = "admin-1") {
  return { auth: authUid == null ? null : { uid: authUid }, data } as any;
}

beforeEach(() => {
  jest.clearAllMocks();
  auditLogAddMock.mockClear();
  // Clear and seed role-specific collections
  for (const key of Object.keys(roleStores)) {
    roleStores[key].clear();
  }
  roleStores.admins.set("admin-1", { uid: "admin-1", role: "ADMIN", status: "ACTIVE", email: "admin@iti.edu" });
  roleStores.principals.set("principal-1", { uid: "principal-1", role: "PRINCIPAL", status: "ACTIVE", email: "principal@iti.edu" });
  roleStores.teachers.set("teacher-1", { uid: "teacher-1", role: "TEACHER", status: "ACTIVE", email: "teacher@iti.edu" });
  roleStores.students.set("student-1", { uid: "student-1", role: "STUDENT", status: "ACTIVE", email: "student@iti.edu" });
  
  tradesDocData = { ...DEFAULT_TRADE };
  tradesListDocs = [
    docSnapshot("TRADE1", { ...DEFAULT_TRADE }),
    docSnapshot("TRADE2", {
      id: "TRADE2",
      code: "T2",
      name: "Trade Two",
      fullName: "Trade Number Two",
      level: "Level 2",
      capacity: 20,
      status: "ACTIVE",
    }),
  ];
  tradeCodeMatches = [];
  legacyTradeCodeMatches = [];
  studentDocs = [];
  tradesDocRefMock = makeTradeDocRef();
  
  installDb();
  setCaller("admin-1", "ADMIN");
});

describe("Trades - Cloud Functions", () => {
  describe("createTrade", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(createTrade.run(requestWith({}, null))).rejects.toThrow(
        "Authentication required.",
      );
    });

    it("rejects non-principal callers", async () => {
      setCaller("teacher-1", "TEACHER");
      await expect(createTrade.run(requestWith({}, "teacher-1"))).rejects.toThrow(
        "Insufficient permissions",
      );
    });

    it("creates trade successfully with ADMIN", async () => {
      const result = await createTrade.run(
        requestWith({
          code: "TRADE1",
          name: "Trade One",
          fullName: "Trade Number One",
          level: "Level 1",
          capacity: 30,
        }),
      );
      expect(result.id).toBe("TRADE1");
      expect(result.code).toBe("TRADE1");
      expect(result.capacity).toBe(30);
      expect(result.notice).toBe(
        "Trade created successfully with capacity 30.",
      );
      expect(tradesDocRefMock.set).toHaveBeenCalledTimes(1);
      expect(auditLogAddMock).toHaveBeenCalledTimes(1);
      expect(auditLogAddMock.mock.calls[0][0]).toMatchObject({
        actorUid: "admin-1",
        targetUid: "TRADE1",
        action: "TRADE_CREATED",
        details: { tradeCode: "TRADE1", requestedCapacity: 30 },
      });
    });

    it("rejects a missing trade code", async () => {
      await expect(
        createTrade.run(requestWith({ name: "Trade One" })),
      ).rejects.toThrow("Trade code is required.");
      expect(tradesDocRefMock.set).not.toHaveBeenCalled();
    });

    it("rejects duplicate trade codes (case-insensitive)", async () => {
      tradeCodeMatches = [docSnapshot("TRADE1", { code: "TRADE1" })];
      await expect(
        createTrade.run(requestWith({ code: "trade1", name: "Duplicate" })),
      ).rejects.toThrow("A trade with code TRADE1 already exists.");
      expect(tradesDocRefMock.set).not.toHaveBeenCalled();
    });

    it("rejects codes that exist only in legacy capital Trades (Phase 2)", async () => {
      legacyTradeCodeMatches = [docSnapshot("LEGACY1", { code: "LEGACY1" })];
      await expect(
        createTrade.run(requestWith({ code: "legacy1", name: "Legacy Duplicate" })),
      ).rejects.toThrow("A trade with code LEGACY1 already exists.");
      expect(tradesDocRefMock.set).not.toHaveBeenCalled();
    });

    it("normalizes capacity below 1 to the minimum of 1", async () => {
      const result = await createTrade.run(
        requestWith({ code: "TRADE9", name: "Tiny Trade", capacity: 0 }),
      );
      expect(result.id).toBe("TRADE9");
      expect(result.capacity).toBe(1);
      expect(result.notice).toBe(
        "Trade created successfully with capacity 1.",
      );
      expect(tradesDocRefMock.set).toHaveBeenCalledWith(
        expect.objectContaining({ code: "TRADE9", capacity: 1 }),
      );
    });
  });

  describe("listTrades", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(listTrades.run(requestWith({}, null))).rejects.toThrow(
        "Authentication required.",
      );
    });

    it("allows PRINCIPAL to see all trades with enrollment counts", async () => {
      setCaller("principal-1", "PRINCIPAL");
      studentDocs = [
        docSnapshot("S1", { tradeId: "TRADE1" }),
        docSnapshot("S2", { tradeId: "TRADE1" }),
        docSnapshot("S3", { tradeId: "TRADE2" }),
      ];

      const result = await listTrades.run(requestWith({}, "principal-1"));
      expect(result.trades).toHaveLength(2);

      const tradeOne = result.trades.find((trade: any) => trade.id === "TRADE1");
      const tradeTwo = result.trades.find((trade: any) => trade.id === "TRADE2");
      expect(tradeOne?.currentEnrollment).toBe(2);
      expect(tradeTwo?.currentEnrollment).toBe(1);
      expect(tradeOne?.code).toBe("T1");
    });

    it("allows filtering by status for PRINCIPAL", async () => {
      setCaller("principal-1", "PRINCIPAL");
      const result = await listTrades.run(requestWith({ status: "ACTIVE" }, "principal-1"));
      expect(result.trades).toBeDefined();
    });

    it("rejects an invalid status filter", async () => {
      setCaller("principal-1", "PRINCIPAL");
      await expect(
        listTrades.run(requestWith({ status: "NOT_A_STATUS" }, "principal-1")),
      ).rejects.toThrow("Invalid status");
    });

    it("allows STUDENT to read trades for reference", async () => {
      // Student must have a trade assigned to see it
      setCaller("student-1", "STUDENT");
      roleStores.students.set("student-1", { 
        uid: "student-1", 
        role: "STUDENT", 
        status: "ACTIVE", 
        email: "student@iti.edu",
        tradeId: "TRADE1"
      });
      const result = await listTrades.run(requestWith({}, "student-1"));
      expect(result.trades).toBeDefined();
      expect(result.trades.length).toBeGreaterThan(0);
    });

    it("rejects inactive callers", async () => {
      setCaller("inactive-principal", "PRINCIPAL", "INACTIVE");
      
      await expect(listTrades.run(requestWith({}, "inactive-principal"))).rejects.toThrow(
        "Account is not active",
      );
    });
  });

  describe("updateTrade", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        updateTrade.run(requestWith({ tradeId: "TRADE1" }, null)),
      ).rejects.toThrow("Authentication required.");
    });

    it("allows ADMIN to update trade capacity", async () => {
      const result = await updateTrade.run(
        requestWith({ tradeId: "TRADE1", capacity: 25 }),
      );
      expect(result.id).toBe("TRADE1");
      expect(result.capacity).toBe(25);
      expect(tradesDocRefMock.update).toHaveBeenCalledWith(
        expect.objectContaining({ capacity: 25 }),
      );
      expect(auditLogAddMock).toHaveBeenCalledTimes(1);
      expect(auditLogAddMock.mock.calls[0][0]).toMatchObject({
        actorUid: "admin-1",
        targetUid: "TRADE1",
        details: { capacityChanged: true, currentEnrollment: 0 },
      });
    });

    it("warns when capacity is reduced below existing enrollment", async () => {
      studentDocs = Array.from({ length: 10 }, (_, index) =>
        docSnapshot(`S${index + 1}`, { tradeId: "TRADE1" }),
      );

      const result = await updateTrade.run(
        requestWith({ tradeId: "TRADE1", capacity: 5 /* below enrollment */ }),
      );

      expect(result.capacity).toBe(5);
      expect(result.notice).toBe(
        "Trade capacity reduced to 5 but 10 students are already enrolled.",
      );
      expect(auditLogAddMock.mock.calls[0][0].details).toMatchObject({
        capacityChanged: true,
        currentEnrollment: 10,
        capacityWarning:
          "Trade capacity reduced to 5 but 10 students are already enrolled.",
      });
    });

    it("allows capacity increase", async () => {
      const result = await updateTrade.run(
        requestWith({ tradeId: "TRADE1", capacity: 50 }),
      );
      expect(result.capacity).toBe(50);
    });

    it("rejects an unknown trade", async () => {
      tradesDocRefMock.get.mockResolvedValue({
        exists: false,
        id: "MISSING",
        data: () => ({}),
      });
      await expect(
        updateTrade.run(requestWith({ tradeId: "MISSING", capacity: 10 })),
      ).rejects.toThrow("Trade not found.");
      expect(tradesDocRefMock.update).not.toHaveBeenCalled();
    });

    it("blocks non-PRINCIPAL from updating trades", async () => {
      setCaller("teacher-1", "TEACHER");
      await expect(
        updateTrade.run(requestWith({ tradeId: "TRADE1" }, "teacher-1")),
      ).rejects.toThrow("Insufficient permissions");
    });
  });
});