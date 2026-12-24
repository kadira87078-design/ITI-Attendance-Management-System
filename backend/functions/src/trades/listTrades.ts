/**
 * List trades with optional status filtering.
 *
 * PRINCIPAL may see all trades. TEACHER only sees trades in their assigned
 * scope; STUDENT only their own trade. The enrollment count query is
 * chunked and skipped entirely when there are no trades, which fixes the
 * `where("tradeId", "in", [])` crash on an empty database.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requireAnyAuthenticated } from "../utils/authz";
import { chunk, getTeacherScope } from "../utils/scopes";
import { resolveStudentDoc } from "../utils/students";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";

export interface TradeRecord {
  id: string;
  code: string;
  name: string;
  fullName: string;
  level: string;
  capacity: number;
  status: string;
  currentEnrollment: number;
}

export interface ListTradesRequest {
  status?: string;
}

export interface ListTradesResponse {
  trades: TradeRecord[];
}

export const listTrades = onCall<ListTradesRequest>(
  async (request): Promise<ListTradesResponse> => {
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

    let query: FirebaseFirestore.Query = adminDb.collection("trades");
    if ((caller.role === "PRINCIPAL" || caller.role === "ADMIN") && status) {
      query = query.where("status", "==", status);
    }

    const snapshot = await query.get();

    // Empty database (or no matching trades): return a valid empty result.
    if (snapshot.empty) {
      return { trades: [] };
    }

    // Scope the visible trades per caller: TEACHER sees only assigned
    // trades; STUDENT sees only their own trade. ADMIN/PRINCIPAL see all.
    let visibleDocs = snapshot.docs;
    if (caller.role === "TEACHER") {
      const scope = await getTeacherScope(caller.uid);
      const assigned = new Set(scope.tradeIds.map((id) => String(id || "").trim().toUpperCase()));
      visibleDocs = visibleDocs.filter((doc) => assigned.has(String(doc.id || "").trim().toUpperCase()));
    } else if (caller.role === "STUDENT") {
      const studentDoc = await resolveStudentDoc(caller.uid);
      const ownTradeId = studentDoc
        ? String((studentDoc.data() ?? {}).tradeId || "").trim().toUpperCase()
        : "";
      visibleDocs = visibleDocs.filter(
        (doc) => String(doc.id || "").trim().toUpperCase() === ownTradeId,
      );
    }
    if (visibleDocs.length === 0) {
      return { trades: [] };
    }

    const tradeIds = visibleDocs.map((doc) => doc.id);
    const countMap: Record<string, number> = {};

    for (const group of chunk(tradeIds)) {
      const studentCounts = await adminDb
        .collection("students")
        .where("tradeId", "in", group)
        .get();
      studentCounts.forEach((doc) => {
        const tradeId = doc.data()?.tradeId;
        if (typeof tradeId === "string" && tradeId.length > 0) {
          countMap[tradeId] = (countMap[tradeId] || 0) + 1;
        }
      });
    }

    if (caller.role === "STUDENT" && visibleDocs.length > 0) {
      countMap[visibleDocs[0].id] = 1;
    }

    const trades: TradeRecord[] = visibleDocs.map((doc) => {
      const data = doc.data() ?? {};
      return {
        id: doc.id,
        code: data.code ?? doc.id,
        name: data.name ?? "",
        fullName: data.fullName ?? data.name ?? "",
        level: data.level ?? "",
        capacity: Number(data.capacity ?? 0),
        status: data.status ?? "",
        currentEnrollment: countMap[doc.id] || 0,
      };
    });

    return { trades };
  },
);
