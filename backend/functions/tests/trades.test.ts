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

let tradesDocData: Record<string, unknown>;
let tradesListDocs: FakeDocSnapshot[];
let tradeCodeMatches: FakeDocSnapshot[];
let studentDocs: FakeDocSnapshot[];
let tradesDocRefMock: {
  get: jest.Mock;
  set: jest.Mock;
  update: jest.Mock;
};
let tradesWhereMock: jest.Mock;

function mockPrincipalCaller() {
  mockedAuth.getUser.mockResolvedValue({
    uid: "principal-1",
    email: "principal@iti.edu",
    customClaims: { role: "PRINCIPAL" },
  });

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
  studentDocs = [];

  const tradesDocRef = {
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
  tradesDocRefMock = tradesDocRef;

  tradesWhereMock = jest.fn((field: string) => {
    // createTrade queries by "code" to enforce uniqueness; listTrades may
    // filter by "status". Both return query snapshots with get().
    if (field === "code") {
      return {
        get: jest.fn(async () => querySnapshot(tradeCodeMatches)),
      };
    }
    return {
      get: jest.fn(async () => querySnapshot(tradesListDocs)),
    };
  });

  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "trades") {
      return {
        doc: jest.fn(() => tradesDocRef),
        where: tradesWhereMock,
        get: jest.fn(async () => querySnapshot(tradesListDocs)),
      };
    }
    if (path === "students") {
      return {
        doc: jest.fn(),
        where: jest.fn(() => ({
          get: jest.fn(async () => querySnapshot(studentDocs)),
        })),
        get: jest.fn(async () => querySnapshot(studentDocs)),
      };
    }
    if (path === "audit_logs") {
      return { add: auditLogAddMock };
    }
    if (path === "users") {
      return {
        doc: jest.fn((id: string) => ({
          get: jest.fn(async () =>
            docSnapshot(id, { uid: id, role: "PRINCIPAL", status: "ACTIVE" }),
          ),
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
});

describe("Trades - Cloud Functions", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("createTrade", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(createTrade.run(requestWith({}, null))).rejects.toThrow(
        "Authentication required.",
      );
    });

    it("rejects non-principal callers", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "t@iti.edu",
        customClaims: { role: "TEACHER" },
      });
      await expect(createTrade.run(requestWith({}))).rejects.toThrow(
        "Insufficient permissions",
      );
    });

    it("creates trade successfully with PRINCIPAL", async () => {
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
        actorUid: "principal-1",
        targetUid: "TRADE1",
        action: "USER_CREATED",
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
      studentDocs = [
        docSnapshot("S1", { tradeId: "TRADE1" }),
        docSnapshot("S2", { tradeId: "TRADE1" }),
        docSnapshot("S3", { tradeId: "TRADE2" }),
      ];

      const result = await listTrades.run(requestWith({}));
      expect(result.trades).toHaveLength(2);

      const tradeOne = result.trades.find((trade: any) => trade.id === "TRADE1");
      const tradeTwo = result.trades.find((trade: any) => trade.id === "TRADE2");
      expect(tradeOne?.currentEnrollment).toBe(2);
      expect(tradeTwo?.currentEnrollment).toBe(1);
      expect(tradeOne?.code).toBe("T1");
    });

    it("allows filtering by status for PRINCIPAL", async () => {
      const result = await listTrades.run(requestWith({ status: "ACTIVE" }));
      expect(result.trades).toBeDefined();
      expect(tradesWhereMock).toHaveBeenCalledWith("status", "==", "ACTIVE");
    });

    it("rejects an invalid status filter", async () => {
      await expect(
        listTrades.run(requestWith({ status: "NOT_A_STATUS" })),
      ).rejects.toThrow("Invalid status");
    });

    it("allows STUDENT to read trades for reference", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "student-1",
        email: "student@iti.edu",
        customClaims: { role: "STUDENT" },
      });

      const result = await listTrades.run(requestWith({}));
      expect(result.trades).toBeDefined();
      expect(result.trades.length).toBeGreaterThan(0);
    });

    it("rejects inactive callers", async () => {
      mockedDb.collection.mockImplementation((path: string) => {
        if (path === "users") {
          return {
            doc: jest.fn((id: string) => ({
              get: jest.fn(async () =>
                docSnapshot(id, {
                  uid: id,
                  role: "PRINCIPAL",
                  status: "INACTIVE",
                }),
              ),
            })),
          };
        }
        return { doc: jest.fn(), get: jest.fn() };
      });

      await expect(listTrades.run(requestWith({}))).rejects.toThrow(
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

    it("allows PRINCIPAL to update trade capacity", async () => {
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
        actorUid: "principal-1",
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
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "teacher@iti.edu",
        customClaims: { role: "TEACHER" },
      });
      await expect(
        updateTrade.run(requestWith({ tradeId: "TRADE1" })),
      ).rejects.toThrow("Insufficient permissions");
    });
  });
});
