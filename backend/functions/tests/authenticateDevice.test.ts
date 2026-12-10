/**
 * Unit tests for iot/authenticateDevice.ts.
 * Firebase Admin SDK is mocked; no production services are used.
 */

jest.mock("../src/utils/admin", () => ({
  adminAuth: {
    getUser: jest.fn(),
  },
  adminDb: {
    collection: jest.fn(),
  },
}), { virtual: true });

import { authenticateDevice } from "../src/iot/authenticateDevice";
import { adminAuth, adminDb } from "../src/utils/admin";

const mockedAuth = adminAuth as unknown as { getUser: jest.Mock };
const mockedDb = adminDb as unknown as { collection: jest.Mock };

const auditAddMock = jest.fn(async () => ({ id: "audit-1" }));

function mockCaller(role: "PRINCIPAL" | "TEACHER" | "STUDENT", active = true) {
  mockedAuth.getUser.mockResolvedValue({
    uid: "caller-1",
    email: "caller@iti.edu",
    customClaims: { role },
  } as any);
  mockedDb.collection.mockImplementation((path: string) => {
    if (path === "audit_logs") {
      return { add: auditAddMock };
    }
    return {
      doc: jest.fn((id: string) => ({
        get: jest.fn(async () => ({
          exists: true,
          id,
          data: () => ({
            isActive: active,
            deviceKeyHash: "expected-key",
            name: "RFID Gate 1",
            role,
            status: "ACTIVE",
          }),
          ref: { set: jest.fn(), update: jest.fn() },
        })),
      })),
    };
  });
}

function requestWith(data: any, authUid: string | null = "caller-1") {
  return { auth: authUid == null ? null : { uid: authUid }, data } as any;
}

describe("authenticateDevice", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    auditAddMock.mockClear();
  });

  it("rejects unauthenticated requests", async () => {
    await expect(
      authenticateDevice.run(requestWith({ deviceId: "dev1", deviceKey: "key" }, null)),
    ).rejects.toThrow("Authentication required.");
  });

  it("rejects non-principal callers", async () => {
    mockCaller("TEACHER");
    await expect(
      authenticateDevice.run(requestWith({ deviceId: "dev1", deviceKey: "expected-key" })),
    ).rejects.toThrow("Insufficient permissions");
  });

  it("rejects unregistered devices", async () => {
    mockCaller("PRINCIPAL");
    mockedDb.collection.mockImplementation((path: string) => {
      if (path === "device_registrations") {
        return {
          doc: jest.fn(() => ({ get: jest.fn(async () => ({ exists: false, data: () => ({}) })) })),
        };
      }
      return {
        doc: jest.fn((id: string) => ({
          get: jest.fn(async () => ({
            exists: true,
            id,
            data: () => ({
              isActive: true,
              deviceKeyHash: "expected-key",
              name: "RFID Gate 1",
              role: "PRINCIPAL",
              status: "ACTIVE",
            }),
          })),
        })),
      };
    });
    await expect(
      authenticateDevice.run(requestWith({ deviceId: "unknown", deviceKey: "key" })),
    ).rejects.toThrow("not registered");
  });

  it("rejects deactivated devices", async () => {
    mockCaller("PRINCIPAL", false);
    await expect(
      authenticateDevice.run(requestWith({ deviceId: "dev1", deviceKey: "expected-key" })),
    ).rejects.toThrow("deactivated");
  });

  it("rejects invalid device keys and audits the failure", async () => {
    mockCaller("PRINCIPAL");
    await expect(
      authenticateDevice.run(requestWith({ deviceId: "dev1", deviceKey: "wrong-key" })),
    ).rejects.toThrow("Invalid device key");
    expect(auditAddMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "DEVICE_AUTHENTICATED",
        details: expect.objectContaining({ result: "FAILED" }),
      }),
    );
  });

  it("returns a session token on success and audits it", async () => {
    mockCaller("PRINCIPAL");
    const result = await authenticateDevice.run(
      requestWith({ deviceId: "dev1", deviceKey: "expected-key" }),
    );

    expect(result.authenticated).toBe(true);
    expect(result.deviceId).toBe("dev1");
    expect(typeof result.sessionToken).toBe("string");
    expect(result.sessionToken.length).toBeGreaterThan(0);
    expect(result.expiresAt).toBeDefined();

    expect(auditAddMock).toHaveBeenCalledWith(
      expect.objectContaining({ details: expect.objectContaining({ result: "SUCCESS" }) }),
    );
  });
});