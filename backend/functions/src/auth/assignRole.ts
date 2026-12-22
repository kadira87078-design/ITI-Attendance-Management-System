/**
 * Role assignment Cloud Function.
 *
 * Only an authenticated, active ADMIN may change another user's role.
 *
 * Security rules enforced here (privilege escalation prevention):
 *   - A user cannot modify their own role.
 *   - Only ADMIN may call this function.
 *   - Target user must exist in Firebase Authentication and Firestore.
 *   - Target role must be one of: TEACHER, STUDENT.
 *   - Setting a target role to ADMIN or PRINCIPAL is blocked to prevent
 *     unauthorized privilege escalation (the separately approved controlled
 *     provisioning procedure is documented in README).
 *
 * On success:
 *   - Firebase Auth custom claim `role` is updated (trusted authorization source).
 *   - The Firestore role-specific profile is updated or moved.
 *   - The change is recorded in the audit log.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminAuth, adminDb } from "../utils/admin";
import { isValidRole } from "../utils/permissions";
import { getCallerUser, requireAdmin } from "../utils/authz";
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
    // 1. Authenticate and authorize the caller (ADMIN only).
    // ------------------------------------------------------------------
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requireAdmin(caller);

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
    // 4. Block ADMIN and PRINCIPAL target roles (prevents unauthorized
    //    privilege escalation). The controlled provisioning procedure is
    //    documented in README.
    // ------------------------------------------------------------------
    if (role === "ADMIN") {
      throw new HttpsError(
        "permission-denied",
        "Assigning the ADMIN role is not allowed via this endpoint. " +
          "Use the separately approved controlled administrator provisioning procedure (see README).",
      );
    }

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

    // Determine the current role from custom claims or by checking role-specific collections.
    const currentClaims = targetAuthUser.customClaims || {};
    const currentRole = isValidRole(currentClaims.role) ? currentClaims.role : null;

    // Helper to find the user's document in role-specific collections.
    async function findUserDocument(): Promise<{
      doc: admin.firestore.DocumentSnapshot;
      sourceCollection: string;
    }> {
      if (currentRole) {
        const doc = await adminDb.collection(currentRole.toLowerCase() + "s").doc(targetAuthUser.uid).get();
        if (!doc.exists) {
          throw new HttpsError("not-found", "Target user profile does not exist.");
        }
        return { doc, sourceCollection: currentRole.toLowerCase() + "s" };
      }
      // Fallback: check all role collections.
      for (const coll of ["admins", "principals", "teachers", "students"]) {
        const doc = await adminDb.collection(coll).doc(targetAuthUser.uid).get();
        if (doc.exists) {
          return { doc, sourceCollection: coll };
        }
      }
      throw new HttpsError("not-found", "Target user profile does not exist.");
    }

    const { doc: targetDoc, sourceCollection } = await findUserDocument();
    const previousRole = (targetDoc.data()?.role as string | undefined) ?? null;

    // ------------------------------------------------------------------
    // 5. Update Firebase Auth custom claims + Firestore document.
    // ------------------------------------------------------------------
    await adminAuth.setCustomUserClaims(targetAuthUser.uid, { role });

    const now = new Date();

    // If role changed, move document to new collection.
    const targetCollection = role.toLowerCase() + "s";
    if (sourceCollection !== targetCollection) {
      // Move document: delete from old, create in new.
      await adminDb.collection(sourceCollection).doc(targetAuthUser.uid).delete();
      const docData = targetDoc.data() || {};
      await adminDb.collection(targetCollection).doc(targetAuthUser.uid).create({
        ...docData,
        role,
        updatedAt: new Date(),
      });
    } else {
      // Same collection, just update.
      await adminDb.collection(sourceCollection).doc(targetAuthUser.uid).update({
        role,
        updatedAt: new Date(),
      });
    }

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
