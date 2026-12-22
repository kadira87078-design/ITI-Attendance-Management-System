"use strict";

// Authorization helpers ported from backend/functions/src/utils/authz.ts and
// utils/permissions.ts. The authenticated caller's identity comes from the
// verified Firebase ID token (Authorization: Bearer ...). Role and status are
// resolved from trusted sources only: the custom claim set by the backend,
// falling back to the Firestore users document. Frontend-supplied roles are
// never trusted.

const { adminAuth, adminDb } = require("./admin");

const ROLES = ["ADMIN", "PRINCIPAL", "TEACHER", "STUDENT"];
const USER_STATUSES = ["ACTIVE", "INACTIVE", "SUSPENDED"];

const ROLE_PERMISSIONS = {
  ADMIN: ["*"],
  // PRINCIPAL is read-only management: explicitly no write permissions.
  PRINCIPAL: [
    "dashboard:view",
    "users:read-all",
    "attendance:read-all",
    "reports:read",
    "trades:read",
    "batches:read",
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

// Callable error code -> HTTP status code.
const CODE_TO_HTTP_STATUS = {
  cancelled: 499,
  unknown: 500,
  "invalid-argument": 400,
  "deadline-exceeded": 504,
  "not-found": 404,
  "already-exists": 409,
  "permission-denied": 403,
  unauthenticated: 401,
  "resource-exhausted": 429,
  "failed-precondition": 412,
  aborted: 409,
  "out-of-range": 400,
  unimplemented: 501,
  internal: 500,
  unavailable: 503,
  "data-loss": 500,
};

class HttpError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "HttpError";
    this.code = code;
    this.message = message;
    this.statusCode = CODE_TO_HTTP_STATUS[code] || 500;
  }
}

function httpStatusForCode(code) {
  return CODE_TO_HTTP_STATUS[code] || 500;
}

function statusStringForCode(code) {
  return String(code || "unknown").toUpperCase().replace(/-/g, "_");
}

function isValidRole(role) {
  return typeof role === "string" && ROLES.includes(role);
}

function isValidStatus(status) {
  return typeof status === "string" && USER_STATUSES.includes(status);
}

function hasPermission(role, permission) {
  if (!role) {
    return false;
  }
  const permissions = ROLE_PERMISSIONS[role] || [];
  if (permissions.includes("*")) {
    return true;
  }
  return permissions.includes(permission);
}

function authHeaderOf(req) {
  if (!req) return null;
  const headers = req.headers || {};
  if (typeof headers.authorization === "string") return headers.authorization;
  if (typeof headers.Authorization === "string") return headers.Authorization;
  if (typeof req.get === "function") {
    try {
      const value = req.get("Authorization");
      if (typeof value === "string") return value;
    } catch {
      // fall through
    }
  }
  return null;
}

// Verifies the Bearer ID token on an Express request and returns the uid.
// Throws HttpError("unauthenticated", ...) when the header is missing or the
// token does not verify.
async function verifyBearer(req) {
  const header = authHeaderOf(req);
  if (!header || typeof header !== "string") {
    throw new HttpError("unauthenticated", "Authentication required.");
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match || !match[1].trim()) {
    throw new HttpError("unauthenticated", "Authentication required.");
  }
  const token = match[1].trim();
  let decoded;
  try {
    decoded = await adminAuth.verifyIdToken(token);
  } catch {
    throw new HttpError("unauthenticated", "Authentication required.");
  }
  if (!decoded || !decoded.uid) {
    throw new HttpError("unauthenticated", "Authentication required.");
  }
  return decoded.uid;
}

// Replica of getCallerUser() in backend/functions/src/utils/authz.ts.
async function getCallerUser(uid) {
  let authUser;
  try {
    authUser = await adminAuth.getUser(uid);
  } catch {
    return null;
  }
  if (!authUser) {
    return null;
  }

  const { findProfile } = require("./collections");
  const claimRole = isValidRole(authUser.customClaims && authUser.customClaims.role)
    ? authUser.customClaims.role
    : undefined;
  const found = await findProfile(adminDb, uid, claimRole);
  if (!found) return null;
  const data = found.data || {};
  const role = claimRole || found.role;
  if (!isValidRole(role)) return null;
  // Approved schema uses isActive Boolean; legacy status string tolerated on read only.
  const status =
    typeof data.isActive === "boolean"
      ? data.isActive
        ? "ACTIVE"
        : "INACTIVE"
      : isValidStatus(data.status)
        ? data.status
        : "INACTIVE";

  return {
    uid,
    email: authUser.email || data.email || null,
    role,
    status,
  };
}

// Replica of requireRole() in authz.ts.
function requireRole(user, allowedRoles) {
  if (!user) {
    throw new HttpError("unauthenticated", "Authentication required.");
  }
  if (user.status !== "ACTIVE") {
    throw new HttpError(
      "permission-denied",
      "Account is not active. Contact the administrator.",
    );
  }
  if (!allowedRoles.includes(user.role)) {
    throw new HttpError("permission-denied", "Insufficient permissions for this operation.");
  }
  return user;
}

function requirePrincipal(user) {
  return requireRole(user, ["PRINCIPAL"]);
}

function requirePrincipalOrAbove(user) {
  return requireRole(user, ["ADMIN", "PRINCIPAL"]);
}

function requireAdmin(user) {
  return requireRole(user, ["ADMIN"]);
}

function requireAdminOrTeacher(user) {
  return requireRole(user, ["ADMIN", "TEACHER"]);
}

function requireTeacherOrStudent(user) {
  return requireRole(user, ["TEACHER", "STUDENT"]);
}

function requireTeacherOrAbove(user) {
  return requireRole(user, ["PRINCIPAL", "TEACHER"]);
}

function requireAnyAuthenticated(user) {
  return requireRole(user, ["ADMIN", "PRINCIPAL", "TEACHER", "STUDENT"]);
}

module.exports = {
  HttpError,
  CODE_TO_HTTP_STATUS,
  httpStatusForCode,
  statusStringForCode,
  ROLES,
  USER_STATUSES,
  ROLE_PERMISSIONS,
  isValidRole,
  isValidStatus,
  hasPermission,
  verifyBearer,
  getCallerUser,
  requireRole,
  requirePrincipal,
  requirePrincipalOrAbove,
  requireAdmin,
  requireAdminOrTeacher,
  requireTeacherOrStudent,
  requireTeacherOrAbove,
  requireAnyAuthenticated,
};
