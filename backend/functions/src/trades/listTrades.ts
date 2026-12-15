/**
 * List trades with optional status filtering.
 *
 * PRINCIPAL may see all trades. TEACHER and STUDENT may read trades for
 * reference (rules allow authenticated reads). The enrollment count query is
 * chunked and skipped entirely when there are no trades, which fixes the
 * `where("tradeId", "in", [])` crash on an empty database.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requireAnyAuthenticated } from "../utils/authz";
import { chunk } from "../utils/scopes";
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

    const tradeIds = snapshot.docs.map((doc) => doc.id);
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

    const trades: TradeRecord[] = snapshot.docs.map((doc) => {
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
