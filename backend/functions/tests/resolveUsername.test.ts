/**
 * Unit tests for auth/resolveUsername.ts.
 *
 * Verifies username -> email resolution used by the login page, and that
 * unknown/malformed identifiers fail with the same generic error so account
 * existence is not revealed. Firebase Admin SDK is mocked.
 */

jest.mock("../src/utils/admin", () => ({
  adminDb: { collection: jest.fn() }
}));

import { adminDb } from "../src/utils/admin";
import { resolveUsername } from "../src/auth/resolveUsername";

const mockedDb = adminDb as unknown as { collection: jest.Mock };

const mockCollections: Record<string, Map<string, { exists: boolean; data: Record<string, unknown> }>> = {
  admins: new Map(),
  principals: new Map(),
  teachers: new Map(),
  students: new Map(),
};

function setupCollectionMock(collectionName: string) {
  const mockColl = mockCollections[collectionName] || new Map();
  return {
    where: (field: string, _op: string, value: unknown) => ({
      limit: () => ({
        get: jest.fn(async () => {
          const docs = Array.from(mockColl.values())
            .filter((doc) => (doc.data as Record<string, unknown>)[field] === value)
            .map((doc, index) => ({ id: `user-${index}`, data: () => doc.data }));
          return { empty: docs.length === 0, docs };
        }),
      }),
    }),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  for (const key of Object.keys(mockCollections)) {
    mockCollections[key].clear();
  }
  mockedDb.collection.mockImplementation((collectionName: string) => {
    return setupCollectionMock(collectionName);
  });
});

describe("resolveUsername", () => {
  it("resolves a username to its account email", async () => {
    mockCollections["admins"].set("user-1", { exists: true, data: { username: "alice", email: "Alice@ITI.edu" } });
    await expect(
      resolveUsername.run({ data: { username: " ALICE " } } as any)
    ).resolves.toEqual({ email: "alice@iti.edu" });
  });

  it("resolves a username in principals collection", async () => {
    mockCollections["principals"].set("user-2", { exists: true, data: { username: "bob", email: "Bob@ITI.edu" } });
    await expect(
      resolveUsername.run({ data: { username: "bob" } } as any)
    ).resolves.toEqual({ email: "bob@iti.edu" });
  });

  it("resolves a username in teachers collection", async () => {
    mockCollections["teachers"].set("user-3", { exists: true, data: { username: "charlie", email: "Charlie@ITI.edu" } });
    await expect(
      resolveUsername.run({ data: { username: "charlie" } } as any)
    ).resolves.toEqual({ email: "charlie@iti.edu" });
  });

  it("resolves a username in students collection", async () => {
    mockCollections["students"].set("user-4", { exists: true, data: { username: "diana", email: "Diana@ITI.edu" } });
    await expect(
      resolveUsername.run({ data: { username: "diana" } } as any)
    ).resolves.toEqual({ email: "diana@iti.edu" });
  });

  it("passes a valid email identifier through unchanged (normalized)", async () => {
    await expect(
      resolveUsername.run({ data: { identifier: " Student@ITI.edu " } } as any)
    ).resolves.toEqual({ email: "student@iti.edu" });

    const mockedDbLocal = require("../src/utils/admin").adminDb as unknown as { collection: jest.Mock };
    expect(mockedDbLocal.collection).not.toHaveBeenCalled();
  });

  it("rejects an unknown username with the generic error", async () => {
    await expect(
      resolveUsername.run({ data: { username: "nobody" } } as any)
    ).rejects.toThrow("Invalid username or password.");
  });

  it("rejects malformed identifiers with the generic error", async () => {
    await expect(
      resolveUsername.run({ data: { username: "ab" } } as any)
    ).rejects.toThrow("Invalid username or password.");

    await expect(
      resolveUsername.run({ data: { username: "not an email@" } } as any)
    ).rejects.toThrow("Invalid username or password.");
  });

  it("rejects a matching record that has no usable email", async () => {
    mockCollections["admins"].set("user-1", { exists: true, data: { username: "broken" } });

    await expect(
      resolveUsername.run({ data: { username: "broken" } } as any)
    ).rejects.toThrow("Invalid username or password.");
  });

  it("rejects a matching record that has empty email", async () => {
    mockCollections["admins"].set("user-1", { exists: true, data: { username: "emptyemail", email: "" } });

    await expect(
      resolveUsername.run({ data: { username: "emptyemail" } } as any)
    ).rejects.toThrow("Invalid username or password.");
  });

  it("rejects a matching record that has whitespace-only email", async () => {
    mockCollections["admins"].set("user-1", { exists: true, data: { username: "whitespace", email: "   " } });

    await expect(
      resolveUsername.run({ data: { username: "whitespace" } } as any)
    ).rejects.toThrow("Invalid username or password.");
  });
});