/**
 * Unit test for the backend health-check HTTP function (src/index.ts).
 * No emulator or production service is required.
 */

jest.mock("../src/utils/admin", () => ({
  adminDb: {
    collection: jest.fn(),
  },
}), { virtual: true });

import { healthCheck } from "../src/index";
import { adminDb } from "../src/utils/admin";

const mockedDb = adminDb as unknown as { collection: jest.Mock };

describe("healthCheck", () => {
  let mockReq: any;
  let mockRes: any;

  beforeEach(() => {
    jest.clearAllMocks();
    mockReq = {};
    mockRes = {
      set: jest.fn().mockReturnThis(),
      status: jest.fn().mockReturnThis(),
      send: jest.fn(),
    };
    mockedDb.collection.mockReturnValue({
      limit: jest.fn().mockReturnThis(),
      get: jest.fn(async () => ({ docs: [] })),
    });
  });

  it("returns 200 and OK status when Firestore is reachable", async () => {
    await healthCheck(mockReq, mockRes);

    expect(mockRes.status).toHaveBeenCalledWith(200);
    const body = JSON.parse(mockRes.send.mock.calls[0][0]);
    expect(body.status).toBe("ok");
    expect(body.checks.firestore).toBe("reachable");
    expect(body.phase).toBe(1);
    expect(Array.isArray(body.functions)).toBe(true);
    expect(body.functions).toContain("createUser");
    expect(body.functions).toContain("assignRole");
  });

  it("returns 503 degraded when Firestore is unreachable", async () => {
    mockedDb.collection.mockImplementation(() => {
      throw new Error("connection refused");
    });

    await healthCheck(mockReq, mockRes);

    expect(mockRes.status).toHaveBeenCalledWith(503);
    const body = JSON.parse(mockRes.send.mock.calls[0][0]);
    expect(body.status).toBe("degraded");
    expect(body.checks.firestore).toBe("unreachable");
    expect(body.checks.firestoreError).toBe("connection refused");
  });
});
