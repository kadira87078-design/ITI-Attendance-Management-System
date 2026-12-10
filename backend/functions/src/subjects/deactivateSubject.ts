/**
 * Subject deactivate Cloud Function.
 *
 * Only a PRINCIPAL may deactivate a subject. Deactivation changes the
 * status to INACTIVE and retains the subject record for audit purposes.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface DeactivateSubjectRequest {
  subjectId: string;
}

export interface DeactivateSubjectResponse {
  id: string;
  code: string;
  name: string;
  status: string;
  notice: string;
}

export const deactivateSubject = onCall<DeactivateSubjectRequest>(
  async (request): Promise<DeactivateSubjectResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    if (!caller) {
      throw new HttpsError("permission-denied", "Authentication required.");
    }
    requirePrincipal(caller);

    const { subjectId } = request.data;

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
      status: "INACTIVE",
      updatedAt: new Date(),
    };

    await subjectRef.update(updateData);

    await logAudit({
      actorUid: caller.uid,
      targetUid: normalizedSubjectId,
      action: AuditAction.USER_STATUS_CHANGED,
      details: {
        subjectId: normalizedSubjectId,
        previousStatus: "ACTIVE",
        newStatus: "INACTIVE",
        deactivatedBy: caller.uid,
      },
    });

    return {
      id: normalizedSubjectId,
      code: subjectDoc.data()?.code,
      name: subjectDoc.data()?.name,
      status: "INACTIVE",
      notice: "Subject deactivated successfully.",
    };
  },
);