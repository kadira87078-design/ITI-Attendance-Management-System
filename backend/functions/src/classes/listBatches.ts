/**
 * List batches with optional trade and status filtering.
 *
 * PRINCIPAL may see all batches. TEACHER may see batches in an assigned trade
 * or an explicitly assigned batch. STUDENT is denied. An unassigned teacher
 * receives an empty result.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { FieldPath } from "firebase-admin/firestore";
import { adminDb } from "../utils/admin";
import { getCallerUser, requireAnyAuthenticated } from "../utils/authz";
import { chunk, getTeacherScope, hasTeacherScope } from "../utils/scopes";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";

export interface BatchRecord {
  id: string;
  name: string;
  tradeId?: string;
  academicYear: string;
  status: string;
}

export interface ListBatchesRequest {
  tradeId?: string;
  status?: string;
}

export interface ListBatchesResponse {
  batches: BatchRecord[];
}

function toRecord(id: string, data: FirebaseFirestore.DocumentData): BatchRecord {
  return {
    id,
    name: data.name ?? "",
    tradeId: data.tradeId ?? "",
    academicYear: data.academicYear ?? "",
    status: data.status ?? "",
  };
}

export const listBatches = onCall<ListBatchesRequest>(
  async (request): Promise<ListBatchesResponse> => {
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

    const batches = new Map<string, BatchRecord>();

    if (caller.role === "PRINCIPAL" || caller.role === "ADMIN") {
      let query: FirebaseFirestore.Query = adminDb.collection("batches");
      if (tradeId) {
        query = query.where("tradeId", "==", tradeId);
      }
      if (status) {
        query = query.where("status", "==", status);
      }
      const snapshot = await query.get();
      snapshot.forEach((doc) => batches.set(doc.id, toRecord(doc.id, doc.data())));
    } else if (caller.role === "TEACHER") {
      const scope = await getTeacherScope(caller.uid);
      if (!hasTeacherScope(scope)) {
        return { batches: [] };
      }

      const tradeIds = tradeId
        ? scope.tradeIds.filter((id) => id === tradeId)
        : scope.tradeIds;

      for (const group of chunk(tradeIds)) {
        const snapshot = await adminDb
          .collection("batches")
          .where("tradeId", "in", group)
          .get();
        snapshot.forEach((doc) => batches.set(doc.id, toRecord(doc.id, doc.data())));
      }

      // Explicit batch assignments are visible even when the batch's trade is
      // not assigned to the teacher.
      const batchIds = tradeId ? [] : scope.batchIds;
      for (const group of chunk(batchIds)) {
        const snapshot = await adminDb
          .collection("batches")
          .where(FieldPath.documentId(), "in", group)
          .get();
        snapshot.forEach((doc) => batches.set(doc.id, toRecord(doc.id, doc.data())));
      }
    } else {
      throw new HttpsError("permission-denied", "Students cannot list batches.");
    }

    let records = Array.from(batches.values());
    if (status) {
      records = records.filter((batch) => batch.status === status);
    }

    return { batches: records };
  },
);
