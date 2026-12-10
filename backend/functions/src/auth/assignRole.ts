/**
 * Role assignment Cloud Function.
 *
 * Only an authenticated, active PRINCIPAL may change another user's role.
 *
 * Security rules enforced here (privilege escalation prevention):
 *   - A user cannot modify their own role.
 *   - Only PRINCIPAL may call this function.
 *   - Target user must exist in Firebase Authentication and Firestore.
 *   - Target role must be one of: PRINCIPAL, TEACHER, STUDENT.
 *   - Setting a target role to PRINCIPAL is blocked to prevent unauthorized
 *     privilege escalation (bootstrap procedure documented in README).
 *
 * On success:
 *   - Firebase Auth custom claim `role` is updated (trusted authorization source).
 *   - The Firestore users document is synchronized.
 *   - The change is recorded in the audit log.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminAuth, adminDb } from "../utils/admin";
import { isValidRole } from "../utils/permissions";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface AssignRoleRequest {
  targetUid: string;
  role: string;
}

export interface AssignRoleResponse {
  uid: string;
  role: string;
  previousRole: string | null;
}

export const assignRole = onCall<AssignRoleRequest>(
  async (request): Promise<AssignRoleResponse> => {
    // ------------------------------------------------------------------
    // 1. Authenticate and authorize the caller (PRINCIPAL only).
    // ------------------------------------------------------------------
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requirePrincipal(caller);

    // ------------------------------------------------------------------
    // 2. Prevent users from modifying their own roles.
    // ------------------------------------------------------------------
    const { targetUid, role } = request.data;

    if (!targetUid || typeof targetUid !== "string" || targetUid.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Target user UID is required.");
    }

    if (targetUid === request.auth.uid) {
      throw new HttpsError(
        "permission-denied",
        "You cannot modify your own role.",
      );
    }

    // ------------------------------------------------------------------
    // 3. Validate the role value.
    // ------------------------------------------------------------------
    if (!isValidRole(role)) {
      throw new HttpsError(
        "invalid-argument",
        "Invalid role. Allowed values: TEACHER, STUDENT.",
      );
    }

    // ------------------------------------------------------------------
    // 4. Block setting target role to PRINCIPAL (prevents unauthorized
    //     privilege escalation). Bootstrap procedure documented in README.
    // ------------------------------------------------------------------
    if (role === "PRINCIPAL") {
      throw new HttpsError(
        "permission-denied",
        "Assigning the PRINCIPAL role is not allowed via this endpoint. " +
          "Use the secure administrator bootstrap procedure (see README).",
      );
    }

    // ------------------------------------------------------------------
    // 4. Validate the target user exists (Authentication + Firestore).
    // ------------------------------------------------------------------
    let targetAuthUser: admin.auth.UserRecord;
    try {
      targetAuthUser = await adminAuth.getUser(targetUid.trim());
    } catch (err) {
      const authErr = err as { code?: string };
      if (authErr.code === "auth/user-not-found") {
        throw new HttpsError("not-found", "Target user does not exist.");
      }
      throw new HttpsError("internal", "Failed to look up the target user.");
    }

    const targetDoc = await adminDb.collection("users").doc(targetAuthUser.uid).get();
    if (!targetDoc.exists) {
      throw new HttpsError("not-found", "Target user profile does not exist.");
    }

    const previousRole = (targetDoc.data()?.role as string | undefined) ?? null;

    // ------------------------------------------------------------------
    // 5. Update Firebase Auth custom claims + Firestore document.
    // ------------------------------------------------------------------
    await adminAuth.setCustomUserClaims(targetAuthUser.uid, { role });

    const now = new Date();
    await targetDoc.ref.update({
      role,
      updatedAt: now,
    });

    // ------------------------------------------------------------------
    // 6. Audit log the role change.
    // ------------------------------------------------------------------
    await logAudit({
      actorUid: caller.uid,
      targetUid: targetAuthUser.uid,
      action: AuditAction.ROLE_ASSIGNED,
      details: {
        previousRole,
        newRole: role,
        changedBy: caller.uid,
      },
    });

    return {
      uid: targetAuthUser.uid,
      role,
      previousRole,
    };
  },
);
