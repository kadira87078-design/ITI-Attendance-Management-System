/**
 * Trade creation Cloud Function.
 *
 * Only a PRINCIPAL may create trades. Trade codes must be unique.
 * Stores trade code, name, full name, level, capacity and status.
 * Capacity is validated against existing student records.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminAuth, adminDb } from "../utils/admin";
import { getCallerUser, requireAdmin } from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface CreateTradeRequest {
  code: string;
  name: string;
  fullName?: string;
  level?: string;
  capacity?: number;
  status?: string;
}

export interface CreateTradeResponse {
  id: string;
  code: string;
  name: string;
  fullName: string;
  level: string;
  capacity: number;
  status: string;
  notice: string;
}

const DEFAULT_STATUS = "ACTIVE";

export const createTrade = onCall<CreateTradeRequest>(
  async (request): Promise<CreateTradeResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requireAdmin(caller);

    const { code, name, fullName, level, capacity, status } = request.data;

    if (!code || typeof code !== "string" || code.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Trade code is required.");
    }

    const normalizedCode = code.trim().toUpperCase();

    if (!name || typeof name !== "string" || name.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Trade name is required.");
    }

    const normalizedName = name.trim();

    // Check for duplicate trade codes across the canonical lowercase
    // `trades` collection and the legacy capital `Trades` collection,
    // so pre-canonicalization records are never duplicated. Writes
    // below always target lowercase `trades`.
    for (const collectionName of ["trades", "Trades"]) {
      const tradeSnapshot = await adminDb.collection(collectionName).where("code", "==", normalizedCode).get();
      if (!tradeSnapshot.empty) {
        throw new HttpsError(
          "already-exists",
          `A trade with code ${normalizedCode} already exists.`,
        );
      }
    }

    const tradeLevel = level ? level.trim() : "Foundation";
    const tradeCapacity = capacity !== undefined ? Math.max(1, capacity) : 50;
    const tradeStatus = status ? status.trim() : DEFAULT_STATUS;

    const tradeId = normalizedCode; // Use code as document ID for simplicity
    const now = new Date();

    await adminDb.collection("trades").doc(tradeId).set({
      code: normalizedCode,
      name: normalizedName,
      fullName: fullName ? fullName.trim() : normalizedName,
      level: tradeLevel,
      capacity: tradeCapacity,
      status: tradeStatus,
      createdAt: now,
      updatedAt: now,
    });

    // Check capacity against existing students in this trade
    const studentsInTrade = await adminDb
      .collection("students")
      .where("tradeId", "==", normalizedCode)
      .get();

    const currentEnrollment = studentsInTrade.size;
    const overCapacity = tradeCapacity < currentEnrollment;

    await logAudit({
      actorUid: caller.uid,
      targetUid: tradeId,
      action: AuditAction.TRADE_CREATED,
      details: {
        tradeCode: normalizedCode,
        tradeName: normalizedName,
        requestedCapacity: tradeCapacity,
        currentEnrollment,
        overCapacity: overCapacity,
        createdBy: caller.uid,
      },
    });

    return {
      id: tradeId,
      code: normalizedCode,
      name: normalizedName,
      fullName: fullName ? fullName.trim() : normalizedName,
      level: tradeLevel,
      capacity: tradeCapacity,
      status: tradeStatus,
      notice:
        overCapacity
          ? `Trade created with capacity ${tradeCapacity} but ${currentEnrollment} students already enrolled (over capacity).`
          : `Trade created successfully with capacity ${tradeCapacity}.`,
    };
  },
);