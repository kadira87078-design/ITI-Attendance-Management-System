/**
 * List subjects with optional trade and status filtering.
 *
 * PRINCIPAL may see all subjects. TEACHER may see only subjects in an assigned
 * trade. STUDENT cannot list subjects. An unassigned teacher receives an empty
 * result instead of an institute-wide scan.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requireAnyAuthenticated } from "../utils/authz";
import { chunk, getTeacherScope, hasTeacherScope } from "../utils/scopes";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";

export interface SubjectRecord {
  id: string;
  code: string;
  name: string;
  tradeId: string;
  classBatchId: string;
  level: string;
  status: string;
}

export interface ListSubjectsRequest {
  tradeId?: string;
  status?: string;
}

export interface ListSubjectsResponse {
  subjects: SubjectRecord[];
}

function toRecord(id: string, data: FirebaseFirestore.DocumentData): SubjectRecord {
  return {
    id,
    code: data.code ?? id,
    name: data.name ?? "",
    tradeId: data.tradeId ?? "",
    classBatchId: data.classBatchId ?? "",
    level: data.level ?? "",
    status: data.status ?? "",
  };
}

export const listSubjects = onCall<ListSubjectsRequest>(
  async (request): Promise<ListSubjectsResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requireAnyAuthenticated(caller);

    const status = request.data?.status;
    if (status !== undefined && status !== null && status !== "" && !isValidStatus(status)) {
      throw new HttpsError(
        "invalid-argument",
        `Invalid status. Allowed values: ${USER_STATUSES.join(", ")}.`,
      );
    }

    const tradeId = typeof request.data?.tradeId === "string" && request.data.tradeId.trim().length > 0
      ? request.data.tradeId.trim()
      : undefined;

    const subjects = new Map<string, SubjectRecord>();

    if (caller.role === "PRINCIPAL") {
      let query: FirebaseFirestore.Query = adminDb.collection("subjects");
      if (tradeId) {
        query = query.where("tradeId", "==", tradeId);
      }
      if (status) {
        query = query.where("status", "==", status);
      }
      const snapshot = await query.get();
      snapshot.forEach((doc) => subjects.set(doc.id, toRecord(doc.id, doc.data())));
    } else if (caller.role === "TEACHER") {
      const scope = await getTeacherScope(caller.uid);
      if (!hasTeacherScope(scope)) {
        return { subjects: [] };
      }

      const allowedTradeIds = tradeId
        ? scope.tradeIds.filter((id) => id === tradeId)
        : scope.tradeIds;
      if (allowedTradeIds.length === 0) {
        return { subjects: [] };
      }

      for (const group of chunk(allowedTradeIds)) {
        const snapshot = await adminDb
          .collection("subjects")
          .where("tradeId", "in", group)
          .get();
        snapshot.forEach((doc) => subjects.set(doc.id, toRecord(doc.id, doc.data())));
      }
    } else {
      throw new HttpsError("permission-denied", "Students cannot list subjects.");
    }

    let records = Array.from(subjects.values());
    if (status) {
      records = records.filter((subject) => subject.status === status);
    }

    return { subjects: records };
  },
);
