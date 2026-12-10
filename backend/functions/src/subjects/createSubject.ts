/**
 * Subject creation Cloud Function.
 *
 * Only a PRINCIPAL may create subjects. Subjects are associated with a trade
 * and optionally a class/batch. Subject codes must be unique.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface CreateSubjectRequest {
  code: string;
  name: string;
  tradeId: string; // Required: trade this subject belongs to
  classBatchId?: string; // Optional: class/batch this subject is for
  level?: string;
  status?: string;
}

export interface CreateSubjectResponse {
  id: string;
  code: string;
  name: string;
  tradeId: string;
  classBatchId?: string;
  level: string;
  status: string;
  notice: string;
}

export const createSubject = onCall<CreateSubjectRequest>(
  async (request): Promise<CreateSubjectResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requirePrincipal(caller);

    const { code, name, tradeId, classBatchId, level, status } = request.data;

    if (!code || typeof code !== "string" || code.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Subject code is required.");
    }

    const normalizedCode = code.trim().toUpperCase();

    if (!name || typeof name !== "string" || name.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Subject name is required.");
    }

    const normalizedName = name.trim();

    // Check for duplicate subject codes
    const subjectSnapshot = await adminDb.collection("subjects").where("code", "==", normalizedCode).get();
    if (!subjectSnapshot.empty) {
      throw new HttpsError(
        "already-exists",
        `A subject with code ${normalizedCode} already exists.`,
      );
    }

    // Validate that the trade exists
    const tradeDoc = await adminDb.collection("trades").doc(normalizedCode).get();
    // Wait, this is wrong - we need to check the tradeId parameter, not the code
    const tradeCheck = await adminDb.collection("trades").doc(tradeId).get();
    if (!tradeCheck.exists) {
      throw new HttpsError("not-found", "Specified trade does not exist.");
    }

    const subjectLevel = level ? level.trim() : "General";
    const subjectStatus = status ? status.trim() : "ACTIVE";
    const subjectId = normalizedCode; // Use code as document ID
    const now = new Date();

    await adminDb.collection("subjects").doc(subjectId).set({
      code: normalizedCode,
      name: normalizedName,
      tradeId: tradeId.trim(),
      classBatchId: classBatchId ? classBatchId.trim() : "",
      level: subjectLevel,
      status: subjectStatus,
      createdAt: now,
      updatedAt: now,
    });

    await logAudit({
      actorUid: caller.uid,
      targetUid: subjectId,
      action: AuditAction.USER_CREATED,
      details: {
        subjectCode: normalizedCode,
        subjectName: normalizedName,
        tradeId: tradeId.trim(),
        classBatchId: classBatchId ?? "",
        createdBy: caller.uid,
      },
    });

    return {
      id: subjectId,
      code: normalizedCode,
      name: normalizedName,
      tradeId: tradeId.trim(),
      classBatchId: classBatchId ?? "",
      level: subjectLevel,
      status: subjectStatus,
      notice: "Subject created successfully.",
    };
  },
);