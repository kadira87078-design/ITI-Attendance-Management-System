/**
 * Unit tests for the centralized role permission system (utils/permissions.ts).
 * No Firebase services are involved.
 */

import {
  ROLES,
  USER_STATUSES,
  ROLE_PERMISSIONS,
  hasPermission,
  isValidRole,
  isValidStatus,
} from "../src/utils/permissions";

describe("Roles and statuses", () => {
  it("defines the four required roles", () => {
    expect(ROLES).toEqual(["ADMIN", "PRINCIPAL", "TEACHER", "STUDENT"]);
  });

  it("defines the three user statuses", () => {
    expect(USER_STATUSES).toEqual(["ACTIVE", "INACTIVE", "SUSPENDED"]);
  });

  it("validates role values", () => {
    expect(isValidRole("ADMIN")).toBe(true);
    expect(isValidRole("PRINCIPAL")).toBe(true);
    expect(isValidRole("STUDENT")).toBe(true);
    expect(isValidRole("admin")).toBe(false);
    expect(isValidRole("SUPER_ADMIN")).toBe(false);
    expect(isValidRole(undefined)).toBe(false);
    expect(isValidRole(null)).toBe(false);
  });

  it("validates status values", () => {
    expect(isValidStatus("ACTIVE")).toBe(true);
    expect(isValidStatus("SUSPENDED")).toBe(true);
    expect(isValidStatus("active")).toBe(false);
    expect(isValidStatus(undefined)).toBe(false);
  });
});

describe("hasPermission", () => {
  it("returns false for undefined or null roles", () => {
    expect(hasPermission(undefined, "users:read")).toBe(false);
    expect(hasPermission(null, "users:read")).toBe(false);
  });

  it("ADMIN has every permission via wildcard", () => {
    expect(hasPermission("ADMIN", "users:create")).toBe(true);
    expect(hasPermission("ADMIN", "users:assign-role")).toBe(true);
    expect(hasPermission("ADMIN", "attendance:create")).toBe(true);
    expect(hasPermission("ADMIN", "iot:manage-devices")).toBe(true);
    expect(hasPermission("ADMIN", "users:read")).toBe(true);
    expect(hasPermission("ADMIN", "attendance:read-all")).toBe(true);
    expect(hasPermission("ADMIN", "reports:read")).toBe(true);
  });

  it("PRINCIPAL is read-only: reads pass, writes and device management are denied", () => {
    expect(hasPermission("PRINCIPAL", "users:read")).toBe(true);
    expect(hasPermission("PRINCIPAL", "attendance:read-all")).toBe(true);
    expect(hasPermission("PRINCIPAL", "reports:read")).toBe(true);
    expect(hasPermission("PRINCIPAL", "profile:read-own")).toBe(true);
    expect(hasPermission("PRINCIPAL", "users:create")).toBe(false);
    expect(hasPermission("PRINCIPAL", "users:assign-role")).toBe(false);
    expect(hasPermission("PRINCIPAL", "attendance:create")).toBe(false);
    expect(hasPermission("PRINCIPAL", "iot:manage-devices")).toBe(false);
  });

  it("TEACHER can manage attendance and read assigned data, but cannot modify records", () => {
    expect(hasPermission("TEACHER", "attendance:create")).toBe(true);
    expect(hasPermission("TEACHER", "attendance:read-assigned")).toBe(true);
    expect(hasPermission("TEACHER", "users:read-assigned")).toBe(true);
    expect(hasPermission("TEACHER", "reports:read")).toBe(true);
    expect(hasPermission("TEACHER", "users:create")).toBe(false);
    expect(hasPermission("TEACHER", "users:assign-role")).toBe(false);
    expect(hasPermission("TEACHER", "attendance:read-all")).toBe(false);
  });

  it("STUDENT can only read own profile and own attendance", () => {
    expect(hasPermission("STUDENT", "profile:read-own")).toBe(true);
    expect(hasPermission("STUDENT", "attendance:read-own")).toBe(true);
    expect(hasPermission("STUDENT", "users:read")).toBe(false);
    expect(hasPermission("STUDENT", "attendance:create")).toBe(false);
    expect(hasPermission("STUDENT", "attendance:read-all")).toBe(false);
  });

  it("TEACHER can manage attendance and read assigned data, but cannot modify records", () => {
    expect(hasPermission("TEACHER", "attendance:create")).toBe(true);
    expect(hasPermission("TEACHER", "attendance:read-assigned")).toBe(true);
    expect(hasPermission("TEACHER", "users:read-assigned")).toBe(true);
    expect(hasPermission("TEACHER", "reports:read")).toBe(true);
    expect(hasPermission("TEACHER", "users:create")).toBe(false);
    expect(hasPermission("TEACHER", "users:assign-role")).toBe(false);
    expect(hasPermission("TEACHER", "attendance:read-all")).toBe(false);
  });

  it("STUDENT can only read own profile and own attendance", () => {
    expect(hasPermission("STUDENT", "profile:read-own")).toBe(true);
    expect(hasPermission("STUDENT", "attendance:read-own")).toBe(true);
    expect(hasPermission("STUDENT", "users:read")).toBe(false);
    expect(hasPermission("STUDENT", "attendance:create")).toBe(false);
    expect(hasPermission("STUDENT", "attendance:read-all")).toBe(false);
  });
});
