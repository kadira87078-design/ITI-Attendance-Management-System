/**
 * Verifies the legacy Subjects feature is fully removed from the Cloud
 * Functions surface: the removed callables are not exported, their source
 * directory is gone, and firestore.rules has no /subjects/ match block.
 */

jest.mock("../src/utils/admin", () => ({
  adminApp: {},
  adminAuth: {},
  adminDb: {},
}));

import * as fs from "fs";
import * as path from "path";
import * as functions from "../src/index";

const REMOVED = ["createSubject", "listSubjects", "updateSubject", "deactivateSubject"];

describe("subjects feature removal", () => {
  it("does not export the removed subject callables", () => {
    const exported = functions as unknown as Record<string, unknown>;
    for (const name of REMOVED) {
      expect(exported[name]).toBeUndefined();
    }
  });

  it("has no subjects source directory", () => {
    expect(fs.existsSync(path.join(__dirname, "..", "src", "subjects"))).toBe(false);
  });

  it("has no /subjects/ match block in firestore.rules", () => {
    const rules = fs.readFileSync(path.join(__dirname, "..", "..", "firestore.rules"), "utf8");
    expect(rules).not.toMatch(/\/subjects\//);
  });
});
