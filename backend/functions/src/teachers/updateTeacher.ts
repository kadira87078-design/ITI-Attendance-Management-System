/**
 * Teacher update Cloud Function.
 *
 * Only a PRINCIPAL may update teacher details. Trade and batch assignments
 * are validated. Status changes are allowed.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface UpdateTeacherRequest {
  teacherUid: string;
  tradeId?: string;
  batchId?: string;
  status?: string;
}

export interface UpdateTeacherResponse {
  uid: string;
  tradeId: string;
  batchId: string;
  status: string;
  notice: string;
}

export const updateTeacher = onCall<UpdateTeacherRequest>(
  async (request): Promise<UpdateTeacherResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    if (!caller) {
      throw new HttpsError("permission-denied", "Authentication required.");
    }
    requirePrincipal(caller);

    const { teacherUid, tradeId, batchId, status } = request.data;

    if (!teacherUid || typeof teacherUid !== "string" || teacherUid.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Teacher UID is required.");
    }

    const teacherRef = adminDb.collection("teachers").doc(teacherUid.trim());
    const teacherDoc = await teacherRef.get();

    if (!teacherDoc.exists) {
      throw new HttpsError("not-found", "Teacher not found.");
    }

    // Verify caller has permission - PRINCIPAL can update any teacher
    if (caller.role !== "PRINCIPAL" && caller.uid !== teacherUid) {
      throw new HttpsError(
        "permission-denied",
        "Only PRINCIPAL or the teacher own can update this record.",
      );
    }

    const updateData: Record<string, unknown> = {
      updatedAt: new Date(),
    };

    if (tradeId !== undefined && typeof tradeId === "string" && tradeId.trim().length > 0) {
      const tradeCheck = await adminDb.collection("trades").doc(tradeId.trim().toUpperCase()).get();
      if (!tradeCheck.exists) {
        throw new HttpsError("not-found", "Trade not found.");
      }
      updateData.tradeId = tradeId.trim();
    }
    if (batchId !== undefined && typeof batchId === "string" && batchId.trim().length > 0) {
      const batchCheck = await adminDb.collection("batches").doc(batchId.trim()).get();
      if (!batchCheck.exists) {
        throw new HttpsError("not-found", "Batch not found.");
      }
      updateData.batchId = batchId.trim();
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

    await teacherRef.update(updateData);

    const updatedSnapshot = await teacherRef.get();
    const updatedData = updatedSnapshot.data() as {
      tradeId: string;
      batchId: string;
      status: string;
    };

    await logAudit({
      actorUid: caller.uid,
      targetUid: teacherUid,
      action: AuditAction.USER_STATUS_CHANGED,
      details: {
        teacherUid,
        updatedFields: Object.keys(request.data),
        tradeId: tradeId ?? teacherDoc.data()?.tradeId,
        batchId: batchId ?? teacherDoc.data()?.batchId,
        status,
        updatedBy: caller.uid,
      },
    });

    return {
      uid: teacherUid,
      tradeId: updatedData.tradeId,
      batchId: updatedData.batchId,
      status: updatedData.status,
      notice: "Teacher updated successfully.",
    };
  },
);