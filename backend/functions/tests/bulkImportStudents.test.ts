/**
 * Unit tests for bulkImportStudents (mirrors backend/server handlers.js).
 * provisionStudent and Firebase Admin are mocked; no services are used.
 */

jest.mock("../src/utils/admin", () => ({
  adminAuth: { getUser: jest.fn() },
  adminDb: { collection: jest.fn() },
}));

jest.mock("../src/students/provisionStudent", () => ({
  provisionStudent: jest.fn(),
}));

import { HttpsError } from "firebase-functions/v2/https";
import { adminAuth, adminDb } from "../src/utils/admin";
import { provisionStudent } from "../src/students/provisionStudent";
import { bulkImportStudents } from "../src/students/bulkImportStudents";

const mockedAuth = adminAuth as unknown as { getUser: jest.Mock };
const mockedDb = adminDb as unknown as { collection: jest.Mock };
const mockedProvision = provisionStudent as jest.Mock;

function installDb() {
  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "users") {
      return {
        doc: (id: string) => ({
          get: jest.fn(async () => ({
            id,
            exists: true,
            data: () => ({ uid: id, role: "PRINCIPAL", status: "ACTIVE" }),
          })),
        }),
      };
    }
    if (path === "trades") {
      return {
        doc: (id: string) => ({
          get: jest.fn(async () => ({ id, exists: id === "T1", data: () => ({}) })),
        }),
      };
    }
    if (path === "batches") {
      return {
        doc: (id: string) => ({
          get: jest.fn(async () => ({
            id,
            exists: id === "B1",
            data: () => ({ tradeId: "T1" }),
          })),
        }),
      };
    }
    return { doc: jest.fn(), get: jest.fn() };
  });
}

function requestWith(data: any, uid: string | null = "principal-1") {
  return { auth: uid == null ? null : { uid }, data } as any;
}

const baseRow = {
  name: "New Student",
  rollNumber: "S1",
  tradeId: "T1",
  batchId: "B1",
  status: "ACTIVE",
  phone: "+91 98765 43210",
  dateOfBirth: "2005-01-15",
};

beforeEach(() => {
  jest.clearAllMocks();
  installDb();
  mockedAuth.getUser.mockResolvedValue({
    uid: "principal-1",
    email: "principal@iti.edu",
    customClaims: { role: "PRINCIPAL" },
  } as any);
});

describe("bulkImportStudents", () => {
  it("rejects unauthenticated and bad mode", async () => {
    await expect(bulkImportStudents.run(requestWith({ students: [baseRow] }, null))).rejects.toThrow(
      "Authentication required.",
    );
    await expect(
      bulkImportStudents.run(requestWith({ students: [baseRow], mode: "replace" })),
    ).rejects.toThrow('Mode must be "create" or "upsert".');
  });

  it("creates via provisionStudent and counts summary with updated=0 by default", async () => {
    mockedProvision.mockResolvedValue({
      uid: "u1",
      email: "student-s1@iti.edu",
      username: "s1",
      rollNumber: "S1",
      updated: false,
    });
    const res: any = await bulkImportStudents.run(requestWith({ students: [baseRow] }));
    expect(res.summary).toEqual({ total: 1, created: 1, updated: 0, duplicate: 0, invalid: 0, failed: 0 });
    expect(res.results[0].status).toBe("created");
    expect(mockedProvision).toHaveBeenCalledWith(expect.anything(), baseRow, {
      checkTradeBatchExists: true,
      mode: "create",
    });
  });

  it("maps upsert provision result to updated", async () => {
    mockedProvision.mockResolvedValue({
      uid: "u1",
      email: "student-s1@iti.edu",
      username: "s1",
      rollNumber: "S1",
      updated: true,
    });
    const res: any = await bulkImportStudents.run(
      requestWith({ students: [baseRow], mode: "upsert" }),
    );
    expect(res.results[0].status).toBe("updated");
    expect(res.summary.updated).toBe(1);
    expect(mockedProvision.mock.calls[0][2]).toEqual({ checkTradeBatchExists: true, mode: "upsert" });
  });

  it("maps already-exists to duplicate and invalid-argument to invalid", async () => {
    mockedProvision
      .mockRejectedValueOnce(new HttpsError("already-exists", "roll exists"))
      .mockRejectedValueOnce(new HttpsError("invalid-argument", "bad phone"));
    const res: any = await bulkImportStudents.run({
      auth: { uid: "principal-1" },
      data: {
        students: [
          baseRow,
          { ...baseRow, rollNumber: "S2" },
        ],
      },
    } as any);
    expect(res.results.map((r: any) => r.status)).toEqual(["duplicate", "invalid"]);
    expect(res.summary.duplicate).toBe(1);
    expect(res.summary.invalid).toBe(1);
  });

  it("flags in-file duplicate rolls and missing trade without provisioning", async () => {
    mockedProvision.mockResolvedValue({
      uid: "u1",
      email: "student-s1@iti.edu",
      username: "s1",
      rollNumber: "S1",
      updated: false,
    });
    const res: any = await bulkImportStudents.run({
      auth: { uid: "principal-1" },
      data: {
        students: [
          baseRow,
          { ...baseRow },
          { ...baseRow, rollNumber: "S9", tradeId: "NOPE" },
        ],
      },
    } as any);
    expect(res.results.map((r: any) => r.status)).toEqual([
      "created",
      "duplicate",
      "invalid",
    ]);
    expect(mockedProvision).toHaveBeenCalledTimes(1);
  });
});
