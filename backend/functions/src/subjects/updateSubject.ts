/**
 * Subject update Cloud Function.
 *
 * Only a PRINCIPAL may update subject details. Subject code is immutable.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface UpdateSubjectRequest {
  subjectId: string;
  name?: string;
  classBatchId?: string;
  level?: string;
  status?: string;
}

export interface UpdateSubjectResponse {
  id: string;
  code: string;
  name: string;
  tradeId: string;
  classBatchId: string;
  level: string;
  status: string;
  notice: string;
}

export const updateSubject = onCall<UpdateSubjectRequest>(
  async (request): Promise<UpdateSubjectResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    if (!caller) {
      throw new HttpsError("permission-denied", "Authentication required.");
    }
    requirePrincipal(caller);

    const { subjectId, name, classBatchId, level, status } = request.data;

    if (!subjectId || typeof subjectId !== "string" || subjectId.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Subject ID is required.");
    }

    const normalizedSubjectId = subjectId.trim().toUpperCase();

    const subjectRef = adminDb.collection("subjects").doc(normalizedSubjectId);
    const subjectDoc = await subjectRef.get();

    if (!subjectDoc.exists) {
      throw new HttpsError("not-found", "Subject not found.");
    }

    const updateData: Record<string, unknown> = {
      updatedAt: new Date(),
    };

    if (name !== undefined && typeof name === "string" && name.trim().length > 0) {
      updateData.name = name.trim();
    }
    if (classBatchId !== undefined && typeof classBatchId === "string" && classBatchId.trim().length > 0) {
      updateData.classBatchId = classBatchId.trim();
    }
    if (level !== undefined && typeof level === "string" && level.trim().length > 0) {
      updateData.level = level.trim();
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

    await subjectRef.update(updateData);

    const updatedSnapshot = await subjectRef.get();
    const updatedData = updatedSnapshot.data() as {
      code: string;
      name: string;
      tradeId: string;
      classBatchId: string;
      level: string;
      status: string;
    };

    await logAudit({
      actorUid: caller.uid,
      targetUid: normalizedSubjectId,
      action: AuditAction.USER_STATUS_CHANGED,
      details: {
        subjectId: normalizedSubjectId,
        updatedFields: Object.keys(request.data),
        statusChanged: status !== undefined,
        updatedBy: caller.uid,
      },
    });

    return {
      id: normalizedSubjectId,
      code: updatedData.code,
      name: updatedData.name,
      tradeId: updatedData.tradeId,
      classBatchId: updatedData.classBatchId,
      level: updatedData.level,
      status: updatedData.status,
      notice: "Subject updated successfully.",
    };
  },
);