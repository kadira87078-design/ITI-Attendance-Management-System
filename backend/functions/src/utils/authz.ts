/**
 * Authentication and authorization helpers for Cloud Functions.
 *
 * The authenticated caller's identity comes from Firebase Auth (verified ID
 * token). Role and status are resolved from trusted custom claims, falling
 * back to the Firestore role-specific document. Frontend-supplied roles are
 * never trusted.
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

// Map role to its Firestore collection name
const ROLE_COLLECTIONS: Record<Role, string> = {
  ADMIN: "admins",
  PRINCIPAL: "principals",
  TEACHER: "teachers",
  STUDENT: "students",
};

/**
 * Resolves the authenticated caller's application user record.
 *
 * Role resolution order:
 *   1. Firebase Auth custom claim `role` (set only by backend functions).
 *   2. Firestore role-specific document field `role`.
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

  // Role resolution order:
  // 1. Firebase Auth custom claim `role` (set only by backend functions).
  // 2. Firestore role-specific document field `role`.
  const roleFromClaims = isValidRole(authUser.customClaims?.role)
    ? (authUser.customClaims.role as Role)
    : undefined;

  // Determine which collection to read from based on the role claim.
  // If no claim, we must check all role-specific collections (fallback).
  let role: Role | undefined = roleFromClaims;
  let data: Record<string, unknown> = {};
  let docExists = false;

  if (role) {
    const collectionName = ROLE_COLLECTIONS[role];
    if (collectionName) {
      const doc = await adminDb.collection(collectionName).doc(uid).get();
      if (doc.exists) {
        data = doc.data() ?? {};
        docExists = true;
      }
    }
  } else {
    // No role claim: check all role-specific collections (fallback for migration).
    for (const [r, collectionName] of Object.entries(ROLE_COLLECTIONS)) {
      const doc = await adminDb.collection(collectionName).doc(uid).get();
      if (doc.exists) {
        data = doc.data() ?? {};
        role = r as Role;
        docExists = true;
        break;
      }
    }
  }

  if (!docExists || !role) {
    return null;
  }

  const roleFromDoc = isValidRole(data.role) ? (data.role as Role) : undefined;
  const finalRole = roleFromClaims ?? roleFromDoc ?? role;
  if (!isValidRole(finalRole)) {
    return null;
  }

  const status: UserStatus = isValidStatus(data.status) ? data.status : "INACTIVE";

  return {
    uid,
    email: authUser.email ?? (data.email as string | null) ?? null,
    role: finalRole as Role,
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
