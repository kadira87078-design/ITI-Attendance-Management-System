/**
 * Class/Batch creation Cloud Function.
 *
 * Only a PRINCIPAL may create class/batch groups. The document ID is derived
 * from the name; an existing ID is treated as a duplicate instead of being
 * silently overwritten.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface CreateBatchRequest {
  name: string; // e.g. "Grade 10", "Batch A-2024"
  tradeId?: string; // Optional: associated trade
  academicYear?: string; // e.g. "2024-2025"
  status?: string;
}

export interface CreateBatchResponse {
  id: string;
  name: string;
  tradeId?: string;
  academicYear: string;
  status: string;
  notice: string;
}

function batchIdFromName(name: string): string {
  return name.toUpperCase().replace(/\s+/g, "_");
}

export const createBatch = onCall<CreateBatchRequest>(
  async (request): Promise<CreateBatchResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requirePrincipal(caller);

    const { name, tradeId, academicYear, status } = request.data ?? ({} as CreateBatchRequest);

    if (!name || typeof name !== "string" || name.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Batch name is required.");
    }

    const normalizedName = name.trim();
    const normalizedAcademicYear =
      academicYear && academicYear.trim().length > 0
        ? academicYear.trim()
        : `${new Date().getFullYear()}-${new Date().getFullYear() + 1}`;
    const normalizedTradeId = tradeId ? tradeId.trim().toUpperCase() : "";

    let batchStatus = "ACTIVE";
    if (status !== undefined) {
      if (!isValidStatus(status)) {
        throw new HttpsError(
          "invalid-argument",
          `Invalid status. Allowed values: ${USER_STATUSES.join(", ")}.`,
        );
      }
      batchStatus = status;
    }

    if (normalizedTradeId) {
      const tradeDoc = await adminDb.collection("trades").doc(normalizedTradeId).get();
      if (!tradeDoc.exists) {
        throw new HttpsError("not-found", "Specified trade does not exist.");
      }
      const tradeStatus = tradeDoc.data()?.status;
      if (tradeStatus && tradeStatus !== "ACTIVE") {
        throw new HttpsError(
          "failed-precondition",
          "Specified trade is not active.",
        );
      }
    }

    const batchId = batchIdFromName(normalizedName);
    const batchRef = adminDb.collection("batches").doc(batchId);
    const existing = await batchRef.get();
    if (existing.exists) {
      throw new HttpsError(
        "already-exists",
        `A batch named ${normalizedName} already exists.`,
      );
    }

    const now = new Date();
    try {
      // `create` is atomic: two concurrent requests cannot both succeed.
      await batchRef.create({
        name: normalizedName,
        tradeId: normalizedTradeId,
        academicYear: normalizedAcademicYear,
        status: batchStatus,
        createdAt: now,
        updatedAt: now,
      });
    } catch (err) {
      if ((err as { code?: number | string }).code === 6 || (err as { code?: string }).code === "already-exists") {
        throw new HttpsError(
          "already-exists",
          `A batch named ${normalizedName} already exists.`,
        );
      }
      throw new HttpsError("internal", "Failed to create the batch.", err as Error);
    }

    await logAudit({
      actorUid: caller.uid,
      targetUid: batchId,
      action: AuditAction.BATCH_CREATED,
      details: {
        batchName: normalizedName,
        academicYear: normalizedAcademicYear,
        tradeId: normalizedTradeId,
        createdBy: caller.uid,
      },
    });

    return {
      id: batchId,
      name: normalizedName,
      tradeId: normalizedTradeId,
      academicYear: normalizedAcademicYear,
      status: batchStatus,
      notice: "Batch created successfully.",
    };
  },
);
