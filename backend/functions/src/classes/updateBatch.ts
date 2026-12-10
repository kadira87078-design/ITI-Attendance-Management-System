/**
 * Batch update Cloud Function.
 *
 * Only a PRINCIPAL may update batch details. Academic year and trade
 * association can be changed. Status changes are allowed.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { isValidStatus, USER_STATUSES, Role } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface UpdateBatchRequest {
  batchId: string;
  name?: string;
  tradeId?: string;
  academicYear?: string;
  status?: string;
}

export interface UpdateBatchResponse {
  id: string;
  name: string;
  tradeId?: string;
  academicYear: string;
  status: string;
  notice: string;
}

export const updateBatch = onCall<UpdateBatchRequest>(
  async (request): Promise<UpdateBatchResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    if (!caller) {
      throw new HttpsError("permission-denied", "Authentication required.");
    }
    requirePrincipal(caller);

    const { batchId, name, tradeId, academicYear, status } = request.data;

    if (!batchId || typeof batchId !== "string" || batchId.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Batch ID is required.");
    }

    const normalizedBatchId = batchId.trim();

    const batchRef = adminDb.collection("batches").doc(normalizedBatchId);
    const batchDoc = await batchRef.get();

    if (!batchDoc.exists) {
      throw new HttpsError("not-found", "Batch not found.");
    }

    const updateData: Record<string, unknown> = {
      updatedAt: new Date(),
    };

    if (name !== undefined && typeof name === "string" && name.trim().length > 0) {
      updateData.name = name.trim();
    }
    if (tradeId !== undefined && typeof tradeId === "string" && tradeId.trim().length > 0) {
      const tradeCheck = await adminDb.collection("trades").doc(tradeId.trim().toUpperCase()).get();
      if (!tradeCheck.exists) {
        throw new HttpsError("not-found", "Trade not found.");
      }
      updateData.tradeId = tradeId.trim();
    }
    if (academicYear !== undefined && typeof academicYear === "string" && academicYear.trim().length > 0) {
      updateData.academicYear = academicYear.trim();
    }
    if (status !== undefined) {
      if (!isValidStatus(status)) {
        throw new HttpsError(
          "invalid-argument",
          `Invalid status. Allowed values: ${USER_STATUSES.join(", ")}.`,
        );
      }
      updateData.status = status;
    }

    await batchRef.update(updateData);

    const updatedSnapshot = await batchRef.get();
    const updatedData = updatedSnapshot.data() as {
      name: string;
      tradeId?: string;
      academicYear: string;
      status: string;
    };

    await logAudit({
      actorUid: caller.uid,
      targetUid: normalizedBatchId,
      action: AuditAction.USER_STATUS_CHANGED,
      details: {
        batchId: normalizedBatchId,
        updatedFields: Object.keys(request.data),
        statusChanged: status !== undefined,
        updatedBy: caller.uid,
      },
    });

    return {
      id: normalizedBatchId,
      name: updatedData.name,
      tradeId: updatedData.tradeId,
      academicYear: updatedData.academicYear,
      status: updatedData.status,
      notice: "Batch updated successfully.",
    };
  },
);