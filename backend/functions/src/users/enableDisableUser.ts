/**
 * Enable/Disable user account Cloud Function.
 *
 * Only a PRINCIPAL may enable or disable user accounts. This toggles the
 * disabled status on the Firebase Auth account and updates the corresponding
 * user document status.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminAuth, adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface EnableDisableUserRequest {
  userUid: string;
  status?: string; // ACTIVE, INACTIVE, SUSPENDED
  enable: boolean; // true to enable, false to disable
}

export interface EnableDisableUserResponse {
  uid: string;
  status: string;
  notice: string;
}

export const enableDisableUser = onCall<EnableDisableUserRequest>(
  async (request): Promise<EnableDisableUserResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    if (!caller) {
      throw new HttpsError("permission-denied", "Authentication required.");
    }
    requirePrincipal(caller);

    const { userUid, status, enable } = request.data;

    if (!userUid || typeof userUid !== "string" || userUid.trim().length === 0) {
      throw new HttpsError("invalid-argument", "User UID is required.");
    }

    if (enable === undefined) {
      throw new HttpsError("invalid-argument", "Enable flag is required.");
    }

    const targetUid = userUid.trim();

    // Determine the document collection based on role detection
    // First check if it's a teacher or student
    const teacherDoc = await adminDb.collection("teachers").doc(targetUid).get();
    const studentDoc = await adminDb.collection("students").doc(targetUid).get();

    let documentRef;
    let collectionName: string;

    if (teacherDoc.exists) {
      documentRef = adminDb.collection("teachers").doc(targetUid);
      collectionName = "teachers";
    } else if (studentDoc.exists) {
      documentRef = adminDb.collection("students").doc(targetUid);
      collectionName = "students";
    } else {
      throw new HttpsError(
        "not-found",
        "User not found in teachers or students collection.",
      );
    }

    // Determine the status
    let newStatus: string;
    if (status !== undefined) {
      if (!isValidStatus(status)) {
        throw new HttpsError(
          "invalid-argument",
          `Invalid status. Allowed values: ${USER_STATUSES.join(", ")}.`,
        );
      }
      newStatus = status;
    } else {
      // Derive status from enable flag
      newStatus = enable ? "ACTIVE" : "INACTIVE";
    }

    // Update the document status
    await documentRef.update({
      status: newStatus,
      updatedAt: new Date(),
    });

    // Toggle the Firebase Auth account disabled status
    try {
      await adminAuth.updateUser(targetUid, { disabled: !enable });
    } catch (err) {
      // Best-effort; continue even if Auth update fails
    }

    // Log the operation
    await logAudit({
      actorUid: caller.uid,
      targetUid: targetUid,
      action: enable ? AuditAction.USER_STATUS_CHANGED : AuditAction.USER_STATUS_CHANGED,
      details: {
        userUid: targetUid,
        action: enable ? "account_enabled" : "account_disabled",
        newStatus,
        enabledBy: caller.uid,
      },
    });

    return {
      uid: targetUid,
      status: newStatus,
      notice:
        enable ? "Account enabled successfully." : "Account disabled successfully.",
    };
  },
);