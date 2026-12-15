/**
 * Centralized role-based permission system for the ITI Attendance System.
 *
 * Roles are never trusted from frontend request bodies. Authorization always
 * uses verified Firebase Auth custom claims or the trusted Firestore user
 * record (see utils/authz.ts).
 */

export type Role = "ADMIN" | "PRINCIPAL" | "TEACHER" | "STUDENT";
export type UserStatus = "ACTIVE" | "INACTIVE" | "SUSPENDED";

export const ROLES: Role[] = ["ADMIN", "PRINCIPAL", "TEACHER", "STUDENT"];
export const USER_STATUSES: UserStatus[] = ["ACTIVE", "INACTIVE", "SUSPENDED"];

export type Permission =
  // User management
  | "users:create"
  | "users:read"
  | "users:read-assigned"
  | "users:update"
  | "users:assign-role"
  | "users:assign-teacher"
  // Attendance
  | "attendance:create"
  | "attendance:read-own"
  | "attendance:read-assigned"
  | "attendance:read-all"
  // Reports
  | "reports:read"
  | "reports:create"
  // IoT / devices
  | "iot:manage-devices"
  | "iot:read-devices"
  // Profile
  | "profile:read-own"
  // Wildcard granted to ADMIN only
  | "*";

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  ADMIN: ["*"],
  // PRINCIPAL is read-only management: explicitly no write permissions.
  PRINCIPAL: [
    "users:read",
    "attendance:read-all",
    "reports:read",
    "profile:read-own",
  ],
  TEACHER: [
    "users:read-assigned",
    "attendance:create",
    "attendance:read-assigned",
    "reports:read",
    "iot:read-devices",
  ],
  STUDENT: ["profile:read-own", "attendance:read-own"],
};

/**
 * Checks whether a role grants a specific permission.
 */
export function hasPermission(role: Role | undefined | null, permission: Permission): boolean {
  if (!role) {
    return false;
  }
  const permissions = ROLE_PERMISSIONS[role];
  if (permissions.includes("*")) {
    return true;
  }
  return permissions.includes(permission);
}

/**
 * Validates that a role value is one of the allowed application roles.
 */
export function isValidRole(role: unknown): role is Role {
  return typeof role === "string" && ROLES.includes(role as Role);
}

/**
 * Validates that a status value is one of the allowed user statuses.
 */
export function isValidStatus(status: unknown): status is UserStatus {
  return typeof status === "string" && USER_STATUSES.includes(status as UserStatus);
}
