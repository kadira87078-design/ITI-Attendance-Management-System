/**
 * Authentication and authorization helpers for Cloud Functions.
 *
 * The authenticated caller's identity comes from Firebase Auth (verified ID
 * token). Role and status are resolved from trusted custom claims, falling
 * back to the Firestore users document. Frontend-supplied roles are never
 * trusted.
 */

import * as admin from "firebase-admin";
import { HttpsError } from "firebase-functions/v2/https";
import { adminAuth, adminDb } from "./admin";
import { isValidRole, isValidStatus, Role, UserStatus } from "./permissions";

export interface AppUser {
  uid: string;
  email: string | null;
  role: Role;
  status: UserStatus;
}

/**
 * Resolves the authenticated caller's application user record.
 *
 * Role resolution order:
 *   1. Firebase Auth custom claim `role` (set only by backend functions).
 *   2. Firestore users document field `role`.
 *
 * Returns null when the user is not found or has no assignable role.
 */
export async function getCallerUser(uid: string): Promise<AppUser | null> {
  let authUser: admin.auth.UserRecord | undefined;
  try {
    authUser = await adminAuth.getUser(uid);
  } catch {
    return null;
  }
  if (!authUser) {
    return null;
  }

  const doc = await adminDb.collection("users").doc(uid).get();
  if (!doc.exists) {
    return null;
  }
  const data = doc.data() ?? {};
  const roleFromClaims = isValidRole(authUser.customClaims?.role)
    ? (authUser.customClaims.role as Role)
    : undefined;
  const roleFromDoc = isValidRole(data.role) ? (data.role as Role) : undefined;

  const role = roleFromClaims ?? roleFromDoc;
  if (!isValidRole(role)) {
    return null;
  }

  const status: UserStatus = isValidStatus(data.status) ? data.status : "INACTIVE";

  return {
    uid,
    email: authUser.email ?? (data.email ?? null),
    role,
    status,
  };
}

/**
 * Requires an authenticated, active caller with one of the allowed roles.
 * Assertion function: narrows the caller type after the call.
 * Throws an HttpsError suitable for returning from a callable function.
 */
export function requireRole(
  user: AppUser | null,
  allowedRoles: Role[],
): asserts user is AppUser {
  if (!user) {
    throw new HttpsError("unauthenticated", "Authentication required.");
  }
  if (user.status !== "ACTIVE") {
    throw new HttpsError(
      "permission-denied",
      "Account is not active. Contact the administrator.",
    );
  }
  if (!allowedRoles.includes(user.role)) {
    throw new HttpsError("permission-denied", "Insufficient permissions for this operation.");
  }
}

export function requirePrincipal(user: AppUser | null): asserts user is AppUser {
  requireRole(user, ["PRINCIPAL"]);
}

export function requirePrincipalOrAbove(user: AppUser | null): asserts user is AppUser {
  requireRole(user, ["ADMIN", "PRINCIPAL"]);
}

export function requireAdmin(user: AppUser | null): asserts user is AppUser {
  requireRole(user, ["ADMIN"]);
}

export function requireAdminOrTeacher(user: AppUser | null): asserts user is AppUser {
  requireRole(user, ["ADMIN", "TEACHER"]);
}

export function requireTeacherOrStudent(user: AppUser | null): asserts user is AppUser {
  requireRole(user, ["TEACHER", "STUDENT"]);
}

export function requireTeacherOrAbove(user: AppUser | null): asserts user is AppUser {
  requireRole(user, ["PRINCIPAL", "TEACHER"]);
}

export function requireAnyAuthenticated(user: AppUser | null): asserts user is AppUser {
  requireRole(user, ["ADMIN", "PRINCIPAL", "TEACHER", "STUDENT"]);
}
