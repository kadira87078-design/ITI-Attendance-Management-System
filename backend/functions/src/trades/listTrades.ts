/**
 * List trades with optional status filtering.
 *
 * PRINCIPAL may see all trades.
 * TEACHER and STUDENT may read trades (for reference).
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { CollectionReference } from "firebase-admin/firestore";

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
    if (!caller) {
      throw new HttpsError("permission-denied", "Authentication required.");
    }

    let query = adminDb.collection("trades");

    // PRINCIPAL can filter by status
    if (caller.role === "PRINCIPAL" && request.data.status) {
      query = query.where("status", "==", request.data.status) as CollectionReference;
    }

    const snapshot = await query.get();

    // Batch count students in each trade
    const tradeIds = snapshot.docs.map((doc) => doc.id);
    const studentCounts = await adminDb
      .collection("students")
      .where("tradeId", "in", tradeIds)
      .get();

    const countMap: Record<string, number> = {};
    studentCounts.forEach((doc) => {
      const tradeId = doc.data()?.tradeId;
      if (tradeId) {
        countMap[tradeId] = (countMap[tradeId] || 0) + 1;
      }
    });

    const trades: TradeRecord[] = [];
    snapshot.forEach((doc) => {
      const data = doc.data() as TradeRecord;
      const currentEnrollment = countMap[doc.id] || 0;
      trades.push({
        id: doc.id,
        code: data.code,
        name: data.name,
        fullName: data.fullName,
        level: data.level,
        capacity: data.capacity,
        status: data.status,
        currentEnrollment,
      });
    });

    return { trades };
  },
);