/**
 * Enable/Disable user account Cloud Function.
 *
 * Only a PRINCIPAL may change another user's account status. The operation is
 * applied atomically to the authoritative profile, the domain profile, and
 * Firebase Authentication. Suspended/disabled users are blocked by the
 * `users/{uid}.status` gate in `getCallerUser` and by the Auth disabled flag.
 *
 * A principal cannot change their own status (prevents locking out the only
 * administrator by accident).
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { isValidStatus, UserStatus, USER_STATUSES } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";
import { applyAccountStatus } from "./accountStatus";

export interface EnableDisableUserRequest {
  userUid: string;
  status?: string; // ACTIVE, INACTIVE, SUSPENDED
  enable?: boolean; // true to enable, false to disable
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
    requirePrincipal(caller);

    const { userUid, status, enable } = request.data ?? ({} as EnableDisableUserRequest);

    if (!userUid || typeof userUid !== "string" || userUid.trim().length === 0) {
      throw new HttpsError("invalid-argument", "User UID is required.");
    }

    const targetUid = userUid.trim();

    if (targetUid === caller.uid) {
      throw new HttpsError(
        "permission-denied",
        "You cannot change your own account status.",
      );
    }

    let newStatus: UserStatus;
    if (status !== undefined) {
      if (!isValidStatus(status)) {
        throw new HttpsError(
          "invalid-argument",
          `Invalid status. Allowed values: ${USER_STATUSES.join(", ")}.`,
        );
      }
      newStatus = status;
    } else if (enable === true) {
      newStatus = "ACTIVE";
    } else if (enable === false) {
      newStatus = "INACTIVE";
    } else {
      throw new HttpsError(
        "invalid-argument",
        "Provide a status or an enable flag.",
      );
    }

    const result = await applyAccountStatus(targetUid, newStatus);

    await logAudit({
      actorUid: caller.uid,
      targetUid,
      action: AuditAction.ACCOUNT_STATUS_CHANGED,
      details: {
        userUid: targetUid,
        role: result.role,
        newStatus,
        changedBy: caller.uid,
      },
    });

    return {
      uid: targetUid,
      status: newStatus,
      notice:
        newStatus === "ACTIVE"
          ? "Account enabled successfully."
          : `Account ${newStatus === "SUSPENDED" ? "suspended" : "disabled"} successfully.`,
    };
  },
);
