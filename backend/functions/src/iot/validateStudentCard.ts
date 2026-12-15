/**
 * Student card validation Cloud Function.
 *
 * Validates an RFID card UID against student records and returns the owning
 * student's information when the card is valid and the student is active.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requireRole } from "../utils/authz";
import { hasPermission } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface ValidateStudentCardRequest {
  cardUid: string;
}

export interface ValidateStudentCardResponse {
  valid: boolean;
  studentUid?: string;
  name?: string;
  email?: string;
  classGroupId?: string | null;
}

export const validateStudentCard = onCall<ValidateStudentCardRequest>(
  async (request): Promise<ValidateStudentCardResponse> => {
    // ------------------------------------------------------------------
    // 1. Authenticate and authorize the caller.
    // ------------------------------------------------------------------
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requireRole(caller, ["ADMIN", "PRINCIPAL", "TEACHER"]);

    if (!hasPermission(caller.role, "iot:read-devices")) {
      throw new HttpsError("permission-denied", "Insufficient permissions.");
    }

    // ------------------------------------------------------------------
    // 2. Validate input.
    // ------------------------------------------------------------------
    const { cardUid } = request.data;
    if (!cardUid || typeof cardUid !== "string" || cardUid.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Card UID is required.");
    }

    const normalizedCardUid = cardUid.trim();

    // ------------------------------------------------------------------
    // 3. Find the student owning this card.
    // ------------------------------------------------------------------
    const studentsSnapshot = await adminDb
      .collection("users")
      .where("role", "==", "STUDENT")
      .where("cardId", "==", normalizedCardUid)
      .limit(1)
      .get();

    if (studentsSnapshot.empty) {
      await logAudit({
        actorUid: caller.uid,
        action: AuditAction.DEVICE_AUTHENTICATED,
        details: { result: "CARD_NOT_FOUND", cardUid: normalizedCardUid },
      });
      return { valid: false };
    }

    const studentDoc = studentsSnapshot.docs[0];
    const student = studentDoc.data() as {
      name?: string;
      email?: string;
      status?: string;
      classGroupId?: string | null;
    };

    const valid = student.status === "ACTIVE";

    await logAudit({
      actorUid: caller.uid,
      targetUid: studentDoc.id,
      action: AuditAction.DEVICE_AUTHENTICATED,
      details: {
        result: valid ? "CARD_VALID" : "STUDENT_INACTIVE",
        cardUid: normalizedCardUid,
      },
    });

    return {
      valid,
      ...(valid && {
        studentUid: studentDoc.id,
        name: student.name,
        email: student.email,
        classGroupId: student.classGroupId ?? null,
      }),
    };
  },
);
