/**
 * Unit tests for auth/resolveUsername.ts.
 *
 * Verifies username -> email resolution used by the login page, and that
 * unknown/malformed identifiers fail with the same generic error so account
 * existence is not revealed. Firebase Admin SDK is mocked.
 */

jest.mock("../src/utils/admin", () => ({
  adminDb: { collection: jest.fn() },
}));

import { adminDb } from "../src/utils/admin";
import { resolveUsername } from "../src/auth/resolveUsername";

const mockedDb = adminDb as unknown as { collection: jest.Mock };

type UserRow = { username?: string; email?: string };

function requestWith(data: Record<string, unknown>) {
  return { data } as any;
}

function mockUsers(rows: UserRow[]) {
  mockedDb.collection.mockImplementation((path: string) => {
    if (path !== "users") {
      throw new Error(`Unexpected collection: ${path}`);
    }
    return {
      where: (field: string, _op: string, value: unknown) => ({
        limit: () => ({
          get: jest.fn(async () => {
            const docs = rows
              .filter((row) => (row as Record<string, unknown>)[field] === value)
              .map((row, index) => ({ id: `user-${index}`, data: () => row }));
            return { empty: docs.length === 0, docs };
          }),
        }),
      }),
    };
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockUsers([]);
});

describe("resolveUsername", () => {
  it("resolves a username to its account email", async () => {
    mockUsers([{ username: "alice", email: "Alice@ITI.edu" }]);

    await expect(
      resolveUsername.run(requestWith({ username: " ALICE " }))
    ).resolves.toEqual({ email: "alice@iti.edu" });
  });

  it("passes a valid email identifier through unchanged (normalized)", async () => {
    await expect(
      resolveUsername.run(requestWith({ identifier: " Student@ITI.edu " }))
    ).resolves.toEqual({ email: "student@iti.edu" });

    expect(mockedDb.collection).not.toHaveBeenCalled();
  });

  it("rejects an unknown username with the generic error", async () => {
    await expect(
      resolveUsername.run(requestWith({ username: "nobody" }))
    ).rejects.toThrow("Invalid username or password.");
  });

  it("rejects malformed identifiers with the generic error", async () => {
    await expect(
      resolveUsername.run(requestWith({ username: "ab" }))
    ).rejects.toThrow("Invalid username or password.");

    await expect(
      resolveUsername.run(requestWith({ username: "not an email@" }))
    ).rejects.toThrow("Invalid username or password.");
  });

  it("rejects a matching record that has no usable email", async () => {
    mockUsers([{ username: "broken" }]);

    await expect(
      resolveUsername.run(requestWith({ username: "broken" }))
    ).rejects.toThrow("Invalid username or password.");
  });
});
