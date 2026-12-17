/**
 * List students with optional filters and pagination.
 *
 * Access rules:
 *   - PRINCIPAL: every student.
 *   - TEACHER:   only students in an assigned trade or batch. A teacher with
 *                no assignment receives an empty result; the query is never
 *                allowed to fall through to an institute-wide scan.
 *   - STUDENT:   only their own student record.
 *
 * Teacher scoping is derived from `teacher_assignments`, which is the same
 * model used by Firestore Security Rules and by the report functions.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { resolveStudentDoc } from "../utils/students";
import { getCallerUser, requireAnyAuthenticated } from "../utils/authz";
import {
  chunk,
  getTeacherScope,
  hasTeacherScope,
  listStudentsInScope,
  matchesTeacherScope,
} from "../utils/scopes";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";

export interface StudentRecord {
  uid: string;
  studentDocId?: string;
  studentKey?: string;
  name: string;
  email: string;
  rollNumber: string;
  tradeId: string;
  batchId: string;
  status: string;
  deviceUserId?: string | null;
}

export interface ListStudentsRequest {
  page?: number;
  pageSize?: number;
  tradeId?: string;
  batchId?: string;
  status?: string;
}

export interface ListStudentsResponse {
  students: StudentRecord[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 500;

function normalizeFilter(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function validateStatusFilter(status: unknown): string | undefined {
  if (status === undefined || status === null || status === "") {
    return undefined;
  }
  if (!isValidStatus(status)) {
    throw new HttpsError(
      "invalid-argument",
      `Invalid status. Allowed values: ${USER_STATUSES.join(", ")}.`,
    );
  }
  return status;
}

function toRecord(id: string, data: FirebaseFirestore.DocumentData): StudentRecord {
  return {
    uid: (data.uid as string) || id,
    studentDocId: id,
    studentKey: id,
    name: data.name ?? "",
    email: data.email ?? "",
    rollNumber: data.rollNumber ?? "",
    tradeId: data.tradeId ?? "",
    batchId: data.batchId ?? "",
    status: data.status ?? "",
    deviceUserId: data.deviceUserId ?? null,
  };
}

function compareStudents(a: StudentRecord, b: StudentRecord): number {
  return a.rollNumber.localeCompare(b.rollNumber, undefined, { numeric: true });
}

export const listStudents = onCall<ListStudentsRequest>(
  async (request): Promise<ListStudentsResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requireAnyAuthenticated(caller);

    const tradeId = normalizeFilter(request.data?.tradeId);
    const batchId = normalizeFilter(request.data?.batchId);
    const status = validateStatusFilter(request.data?.status);

    const requestedPage = Number(request.data?.page);
    const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    const requestedPageSize = Number(request.data?.pageSize);
    const pageSize =
      Number.isInteger(requestedPageSize) && requestedPageSize > 0
        ? Math.min(requestedPageSize, MAX_PAGE_SIZE)
        : DEFAULT_PAGE_SIZE;

    let records: StudentRecord[] = [];

    if (caller.role === "PRINCIPAL" || caller.role === "ADMIN") {
      let query: FirebaseFirestore.Query = adminDb.collection("students");
      if (tradeId === "__unassigned__") {
        query = query.where("tradeId", "==", "");
      } else if (tradeId) {
        query = query.where("tradeId", "==", tradeId);
      }
      if (batchId) {
        query = query.where("batchId", "==", batchId);
      }
      if (status) {
        query = query.where("status", "==", status);
      }
      const snapshot = await query.get();
      records = snapshot.docs.map((doc) => toRecord(doc.id, doc.data()));
    } else if (caller.role === "TEACHER") {
      const scope = await getTeacherScope(caller.uid);

      // Critical fail-closed case: an unassigned teacher must never be able
      // to run an unfiltered query that returns the whole institute.
      if (!hasTeacherScope(scope)) {
        return { students: [], total: 0, page, pageSize, hasMore: false };
      }

      // If the caller asks for a trade/batch outside their assignments, the
      // result is empty rather than a broader query.
      if (tradeId && !scope.tradeIds.includes(tradeId)) {
        return { students: [], total: 0, page, pageSize, hasMore: false };
      }
      if (batchId && !scope.batchIds.includes(batchId)) {
        return { students: [], total: 0, page, pageSize, hasMore: false };
      }

      const scoped = await listStudentsInScope(scope);
      records = scoped
        .filter((student) => matchesTeacherScope(student.data, scope))
        .map((student) => toRecord(student.id, student.data));

      if (tradeId) {
        records = records.filter((student) => student.tradeId === tradeId);
      }
      if (batchId) {
        records = records.filter((student) => student.batchId === batchId);
      }
    } else {
      // STUDENT: own document only. Using a document read (not a query)
      // guarantees another student's record can never be returned.
      const doc = await resolveStudentDoc(caller.uid);
      if (doc) {
        records = [toRecord(doc.id, doc.data() ?? {})];
      }
    }

    if (status) {
      records = records.filter((student) => student.status === status);
    }

    records.sort(compareStudents);

    const total = records.length;
    const start = (page - 1) * pageSize;
    const students = records.slice(start, start + pageSize);

    return {
      students,
      total,
      page,
      pageSize,
      hasMore: start + students.length < total,
    };
  },
);

// Re-exported for tests that prefer explicit chunking behaviour.
export { chunk };
