/** 
 * Unit tests for Trade Cloud Functions. 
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
  createTrade,
  listTrades,
  updateTrade,
} from "../src/trades";

const mockedAuth = adminAuth as unknown as {
  getUser: jest.Mock;
  updateUser: jest.Mock;
  createUser: jest.Mock;
  deleteUser: jest.Mock;
};
const mockedDb = adminDb as unknown as { collection: jest.Mock };

const auditLogAddMock = jest.fn(async () => ({ id: "audit-1" }));
let tradesDocGetMock: jest.Mock;
let tradesDocRefMock: {
  get: jest.Mock;
  set: jest.Mock;
};

function mockPrincipalCaller() {
  mockedAuth.getUser.mockResolvedValue({
    uid: "principal-1",
    email: "principal@iti.edu",
    customClaims: { role: "PRINCIPAL" },
  } as any);

  tradesDocGetMock = jest.fn().mockResolvedValue({
    exists: true,
    id: "TRADE1",
    data: () => ({
      id: "TRADE1",
      code: "T1",
      name: "Trade One",
      fullName: "Trade Number One",
      level: "Level 1",
      capacity: 30,
      status: "ACTIVE",
    }),
  });

  tradesDocRefMock = {
    get: jest.fn().mockResolvedValue({
      exists: true,
      id: "TRADE1",
      data: () => ({
        id: "TRADE1",
        code: "T1",
        name: "Trade One",
        fullName: "Trade Number One",
        level: "Level 1",
        capacity: 30,
        status: "ACTIVE",
      }),
    }),
    set: jest.fn().mockResolvedValue(undefined),
  };

  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "trades") {
      return {
        doc: jest.fn((id: string) => tradesDocRefMock),
        get: tradesDocGetMock,
      };
    }
    if (path === "students") {
      return {
        doc: jest.fn(),
        get: jest.fn(),
        where: jest.fn().mockReturnValue(this),
      };
    }
    if (path === "teacher_assignments") {
      return {
        doc: jest.fn(),
        get: jest.fn(),
        where: jest.fn().mockReturnValue(this),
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
        collection: jest.fn().mockReturnValue({
          get: jest.fn(async () => ({
            docs: [{ data: () => ({ }) }],
          })),
        }),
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
  tradesDocRefMock.set.mockClear();
});

describe("Trades - Cloud Functions", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("createTrade", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        createTrade.run(requestWith({ }))
      ).rejects.toThrow("Authentication required.");
    });

    it "rejects non-principal callers", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "t@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      await expect(
        createTrade.run(requestWith({ }))
      ).rejects.toThrow("Insufficient permissions");
    });

    it "creates trade successfully with PRINCIPAL", async () => {
      mockPrincipalCaller();
      const result = await createTrade.run(
        requestWith({
          tradeId: "TRADE1",
          name: "Trade One",
          fullName: "Trade Number One",
          level: "Level 1",
          capacity: 30,
        })
      );
      expect(result.id).toBe("TRADE1");
      expect(result.capacity).toBe(30);
    });

    it "rejects missing tradeId", async () => {
      await expect(
        createTrade.run(requestWith({ }))
      ).rejects.toThrow("Trade ID is required.");
    });

    it "rejects invalid capacity (below 1)", async () => {
      await expect(
        createTrade.run(
          requestWith({
            tradeId: "TRADE1",
            capacity: 0,
          })
        )
      ).rejects.toThrow("Trade capacity must be at least 1.");
    });
  });

  describe("listTrades", () => {
    it("rejects unauthenticated requests", async () => {
      await expect(
        listTrades.run(requestWith({ }))
      ).rejects.toThrow("Authentication required.");
    });

    it "allows PRINCIPAL to see all trades with enrollment counts", async () => {
      const result = await listTrades.run(requestWith({ }));
      expect(result.trades).toBeDefined();
      expect(result.trades.length).toBeGreaterThan(0);
    });

    it "allows filtering by status for PRINCIPAL", async () => {
      const result = await listTrades.run(
        requestWith({ status: "ACTIVE" })
      );
      expect(result.trades).toBeDefined();
    });

    it "blocks STUDENT from listing trades", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "student-1",
        email: "student@iti.edu",
        customClaims: { role: "STUDENT" },
      } as any);
      await expect(
        listTrades.run(requestWith({ }))
      ).rejects.toThrow("Students may read trades");
    });
  });

  describe("updateTrade", () => {
    beforeEach(() => {
      tradesDocGetMock = jest.fn().mockResolvedValue({
        exists: true,
        id: "TRADE1",
        data: () => ({
          id: "TRADE1",
          code: "T1",
          name: "Trade One",
          fullName: "Trade Number One",
          level: "Level 1",
          capacity: 30,
          status: "ACTIVE",
        }),
      });
    });

    it "rejects unauthenticated requests", async () => {
      await expect(
        updateTrade.run(requestWith({ tradeId: "TRADE1" }, null))
      ).rejects.toThrow("Authentication required.");
    });

    it "allows PRINCIPAL to update trade capacity", async () => {
      const result = await updateTrade.run(
        requestWith({
          tradeId: "TRADE1",
          capacity: 25,
        })
      );
      expect(result.id).toBe("TRADE1");
      expect(result.capacity).toBe(25);
    });

    it "validates capacity against existing enrollment", async () {
      tradesDocGetMock = jest.fn().mockResolvedValue({
        exists: true,
        id: "TRADE1",
        data: () => ({
          id: "TRADE1",
        }),
      });

      await expect(
        updateTrade.run(
          requestWith({
            tradeId: "TRADE1",
            capacity: 5, // too low
          })
        )
      ).rejects.toThrow("Trade capacity reduced to 5 but 10 students are already enrolled.");
    });

    it "allows capacity increase", async () => {
      const result = await updateTrade.run(
        requestWith({
          tradeId: "TRADE1",
          capacity: 50,
        })
      );
      expect(result.capacity).toBe(50);
    });

    it "blocks non-PRINCIPAL from updating trades", async () => {
      mockedAuth.getUser.mockResolvedValue({
        uid: "teacher-1",
        email: "teacher@iti.edu",
        customClaims: { role: "TEACHER" },
      } as any);
      await expect(
        updateTrade.run(requestWith({ tradeId: "TRADE1" }))
      ).rejects.toThrow("Insufficient permissions");
    });
  });
});