/**
 * Trade update Cloud Function.
 *
 * Only a PRINCIPAL may update trade details. Capacity changes are validated
 * against existing student records. Status changes (e.g. deactivate) are allowed.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requireAdmin } from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface UpdateTradeRequest {
  tradeId: string;
  name?: string;
  fullName?: string;
  level?: string;
  capacity?: number;
  status?: string;
}

export interface UpdateTradeResponse {
  id: string;
  code: string;
  name: string;
  fullName: string;
  level: string;
  capacity: number;
  status: string;
  notice: string;
}

export const updateTrade = onCall<UpdateTradeRequest>(
  async (request): Promise<UpdateTradeResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    if (!caller) {
      throw new HttpsError("permission-denied", "Authentication required.");
    }
    requireAdmin(caller);

    const { tradeId, name, fullName, level, capacity, status } = request.data;

    if (!tradeId || typeof tradeId !== "string" || tradeId.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Trade ID is required.");
    }

    const normalizedTradeId = tradeId.trim().toUpperCase();

    const tradeRef = adminDb.collection("trades").doc(normalizedTradeId);
    const tradeDoc = await tradeRef.get();

    if (!tradeDoc.exists) {
      throw new HttpsError("not-found", "Trade not found.");
    }

    const now = new Date();
    const updateData: Record<string, unknown> = {
      updatedAt: now,
    };

    if (name !== undefined && typeof name === "string" && name.trim().length > 0) {
      updateData.name = name.trim();
      // Full Name is no longer collected by the UI: keep the stored legacy
      // fullName mirror in sync unless a caller supplies an explicit one.
      if (!(typeof fullName === "string" && fullName.trim().length > 0)) {
        updateData.fullName = name.trim();
      }
    }
    if (fullName !== undefined && typeof fullName === "string" && fullName.trim().length > 0) {
      updateData.fullName = fullName.trim();
    }
    if (level !== undefined && typeof level === "string" && level.trim().length > 0) {
      updateData.level = level.trim();
    }
    if (capacity !== undefined) {
      updateData.capacity = Math.max(1, capacity);
    }
    if (status !== undefined) {
      updateData.status = status.trim();
    }

    await tradeRef.update(updateData);

    // Validate capacity against existing students if capacity is changed
    let currentEnrollment = 0;
    let capacityWarning = "";
    if (capacity !== undefined) {
      const studentsInTrade = await adminDb
        .collection("students")
        .where("tradeId", "==", normalizedTradeId)
        .get();

      currentEnrollment = studentsInTrade.size;
      if (capacity < currentEnrollment) {
        capacityWarning = `Trade capacity reduced to ${capacity} but ${currentEnrollment} students are already enrolled.`;
      }
    }

    await logAudit({
      actorUid: caller.uid,
      targetUid: normalizedTradeId,
      action: AuditAction.TRADE_UPDATED,
      details: {
        tradeId: normalizedTradeId,
        updatedFields: Object.keys(request.data),
        capacityChanged: capacity !== undefined,
        currentEnrollment,
        capacityWarning,
        updatedBy: caller.uid,
      },
    });

    const tradeSnapshot = await tradeRef.get();
    const tradeData = tradeSnapshot.data() as {
      code: string;
      name: string;
      fullName: string;
      level: string;
      capacity: number;
      status: string;
    };

    return {
      id: normalizedTradeId,
      code: tradeData.code,
      name: tradeData.name,
      fullName: tradeData.fullName,
      level: tradeData.level,
      capacity: tradeData.capacity,
      status: tradeData.status,
      notice:
        capacityWarning || "Trade updated successfully.",
    };
  },
);