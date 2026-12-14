/**
 * Bulk student import Cloud Function.
 *
 * Mirrors `bulkImportStudents` in backend/server/src/handlers.js (exported
 * there as `importStudents`): PRINCIPAL-only, 1,000 rows maximum, per-row
 * results with status created/updated/duplicate/invalid/failed and a
 * summary that also counts `updated`. Optional `mode` is "create"
 * (default) or "upsert"; in upsert mode an existing roll number updates
 * the student's non-empty fields instead of reporting a duplicate.
 *
 * Every row is provisioned through provisionStudent, which persists and
 * validates the profile fields (phone, address, dates, parent/guardian
 * details) and writes audit logs. Temporary passwords are never returned.
 */

import { onCall, HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { provisionStudent, ProvisionStudentRow } from "./provisionStudent";

export interface BulkImportStudentsRequest {
  students: ProvisionStudentRow[];
  mode?: "create" | "upsert";
}

export interface BulkImportResultEntry {
  index: number;
  rollNumber: string;
  status: "created" | "updated" | "duplicate" | "invalid" | "failed";
  reason?: string;
  uid?: string;
  email?: string | null;
  username?: string | null;
}

export interface BulkImportStudentsResponse {
  results: BulkImportResultEntry[];
  summary: {
    total: number;
    created: number;
    updated: number;
    duplicate: number;
    invalid: number;
    failed: number;
  };
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isNonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function canonicalCode(err: unknown): string {
  const raw = (err as { code?: unknown })?.code;
  return String(raw ?? "unknown").replace(/^functions\//, "");
}

export const bulkImportStudents = onCall<BulkImportStudentsRequest>(
  async (request): Promise<BulkImportStudentsResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }
    const caller = await getCallerUser(request.auth.uid);
    requirePrincipal(caller);

    const { students } = request.data || ({} as BulkImportStudentsRequest);
    const mode = request.data && request.data.mode !== undefined ? request.data.mode : "create";

    if (mode !== "create" && mode !== "upsert") {
      throw new HttpsError("invalid-argument", 'Mode must be "create" or "upsert".');
    }
    if (!Array.isArray(students) || students.length === 0) {
      throw new HttpsError("invalid-argument", "At least one student is required.");
    }
    if (students.length > 1000) {
      throw new HttpsError("invalid-argument", "Maximum 1000 students per import.");
    }

    const results: BulkImportResultEntry[] = [];
    const summary: BulkImportStudentsResponse["summary"] = {
      total: students.length,
      created: 0,
      updated: 0,
      duplicate: 0,
      invalid: 0,
      failed: 0,
    };
    const seenRolls = new Set<string>();
    const seenUsernames = new Set<string>();

    const push = (entry: BulkImportResultEntry) => {
      results.push(entry);
      summary[entry.status] += 1;
    };

    for (let index = 0; index < students.length; index++) {
      const row = students[index];
      const echoRoll =
        row && typeof row.rollNumber === "string"
          ? row.rollNumber.trim()
          : row && row.rollNumber !== null && row.rollNumber !== undefined
            ? String(row.rollNumber).trim()
            : "";

      if (!row || typeof row !== "object" || Array.isArray(row)) {
        push({ index, rollNumber: "", status: "invalid", reason: "Student row must be an object." });
        continue;
      }

      let invalidReason: string | null = null;
      if (!isNonEmptyString(row.name)) {
        invalidReason = "Name is required.";
      } else if (!isNonEmptyString(row.rollNumber)) {
        invalidReason = "Roll number is required.";
      } else if (!isNonEmptyString(row.tradeId)) {
        invalidReason = "Trade ID is required.";
      } else if (!isNonEmptyString(row.batchId)) {
        invalidReason = "Batch ID is required.";
      } else if (row.status !== undefined && !isValidStatus(row.status as string)) {
        invalidReason = `Invalid status. Allowed values: ${USER_STATUSES.join(", ")}.`;
      } else if (
        row.email !== undefined &&
        row.email !== null &&
        String(row.email).trim() !== "" &&
        !EMAIL_REGEX.test(String(row.email).trim())
      ) {
        // Optional in the file: login emails are derived from the roll
        // number, but a supplied address must be a valid email format.
        invalidReason = "Invalid email address.";
      }

      if (invalidReason) {
        push({ index, rollNumber: echoRoll, status: "invalid", reason: invalidReason });
        continue;
      }

      const normalizedRoll = (row.rollNumber as string).trim().toUpperCase();

      let tradeExists = false;
      let batchExists = false;
      let batchTradeId = "";
      try {
        const tradeDoc = await adminDb
          .collection("trades")
          .doc((row.tradeId as string).trim().toUpperCase())
          .get();
        tradeExists = tradeDoc.exists;
        if (tradeExists) {
          const batchDoc = await adminDb
            .collection("batches")
            .doc((row.batchId as string).trim())
            .get();
          batchExists = batchDoc.exists;
          if (batchExists) batchTradeId = String(batchDoc.data()?.tradeId || "").trim();
        }
      } catch (err) {
        push({
          index,
          rollNumber: echoRoll,
          status: "failed",
          reason: err instanceof Error ? err.message : "Failed to verify trade or batch.",
        });
        continue;
      }

      if (!tradeExists) {
        push({ index, rollNumber: echoRoll, status: "invalid", reason: "Specified trade does not exist." });
        continue;
      }
      if (!batchExists) {
        push({ index, rollNumber: echoRoll, status: "invalid", reason: "Specified batch does not exist." });
        continue;
      }
      if (batchTradeId && batchTradeId.toUpperCase() !== (row.tradeId as string).trim().toUpperCase()) {
        push({
          index,
          rollNumber: echoRoll,
          status: "invalid",
          reason: "Batch does not belong to the selected trade.",
        });
        continue;
      }

      if (seenRolls.has(normalizedRoll)) {
        push({ index, rollNumber: echoRoll, status: "duplicate", reason: "Duplicate roll number within file." });
        continue;
      }
      seenRolls.add(normalizedRoll);

      const rowUsername =
        typeof row.username === "string" ? row.username.trim().toLowerCase() : "";
      if (rowUsername) {
        if (seenUsernames.has(rowUsername)) {
          push({ index, rollNumber: echoRoll, status: "duplicate", reason: "Duplicate username within file." });
          continue;
        }
        seenUsernames.add(rowUsername);
      }

      try {
        const provisioned = await provisionStudent(caller, row, {
          checkTradeBatchExists: true,
          mode,
        });
        push({
          index,
          rollNumber: provisioned.rollNumber,
          status: provisioned.updated ? "updated" : "created",
          uid: provisioned.uid,
          email: provisioned.email,
          username: provisioned.username,
        });
      } catch (err) {
        const code = canonicalCode(err);
        const message = err instanceof Error ? err.message : "Failed to create student.";
        if (code === "already-exists") {
          push({ index, rollNumber: echoRoll, status: "duplicate", reason: message });
        } else if (code === "invalid-argument" || code === "not-found") {
          push({ index, rollNumber: echoRoll, status: "invalid", reason: message });
        } else {
          push({ index, rollNumber: echoRoll, status: "failed", reason: message });
        }
      }
    }

    return { results, summary };
  },
);

// Frontend calls this endpoint as `importStudents` (see studentService.js);
// the Express server exports it under both names.
export const importStudents = bulkImportStudents;
