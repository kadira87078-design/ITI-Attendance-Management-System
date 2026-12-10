/**
 * Class/Batch creation Cloud Function.
 *
 * Only a PRINCIPAL may create class/batch groups. Stores academic year/session
 * information and relationships to trades.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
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

export const createBatch = onCall<CreateBatchRequest>(
  async (request): Promise<CreateBatchResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requirePrincipal(caller);

    const { name, tradeId, academicYear, status } = request.data;

    if (!name || typeof name !== "string" || name.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Batch name is required.");
    }

    const normalizedName = name.trim();
    const normalizedAcademicYear = academicYear || new Date().getFullYear() + "-" + (new Date().getFullYear() + 1);
    const tradeIdTrim = tradeId ? tradeId.trim() : "";
    const tradeCheck = tradeIdTrim ? adminDb.collection("trades").doc(tradeIdTrim).get() : Promise.resolve({ exists: true });

    await tradeCheck.then((doc) => {
      if (!doc.exists && tradeIdTrim) {
        throw new HttpsError("not-found", "Specified trade does not exist.");
      }
    }).catch(() => {
      throw new HttpsError("not-found", "Specified trade does not exist.");
    });

    const batchStatus = status || "ACTIVE";
    const batchId = normalizedName.toUpperCase().replace(/\s+/g, "_"); // Generate ID from name
    const now = new Date();

    await adminDb.collection("batches").doc(batchId).set({
      name: normalizedName,
      tradeId: tradeIdTrim,
      academicYear: normalizedAcademicYear,
      status: batchStatus,
      createdAt: now,
      updatedAt: now,
    });

    await logAudit({
      actorUid: caller.uid,
      targetUid: batchId,
      action: AuditAction.USER_CREATED,
      details: {
        batchName: normalizedName,
        academicYear: normalizedAcademicYear,
        tradeId: tradeIdTrim,
        createdBy: caller.uid,
      },
    });

    return {
      id: batchId,
      name: normalizedName,
      tradeId: tradeIdTrim,
      academicYear: normalizedAcademicYear,
      status: batchStatus,
      notice: "Batch created successfully.",
    };
  },
);