"use strict";

/**
 * Login ID Registry
 *
 * Centralized registry for unique login identifiers across all roles.
 * Document ID = loginId, data = { uid, role, email, createdAt, updatedAt }
 * 
 * This replaces the old username/loginId uniqueness checks that queried
 * the users collection. All role-specific collections now share a single
 * login_id_registry for global uniqueness enforcement.
 */

const { adminDb } = require("./admin");

const LOGIN_ID_REGISTRY_COLLECTION = "login_id_registry";

/**
 * Check if a login ID is available (not registered).
 * @param {string} loginId - The login ID to check.
 * @param {string} [excludeUid] - UID to exclude from the check (for updates).
 * @returns {Promise<boolean>} True if available.
 */
async function assertLoginIdAvailable(loginId, excludeUid = null) {
  const doc = await adminDb.collection("login_id_registry").doc(loginId).get();
  if (doc.exists) {
    const data = doc.data() || {};
    if (excludeUid && data.uid === excludeUid) {
      return true; // Same user updating their own login ID
    }
    throw new Error(`Login ID "${loginId}" is already taken.`);
  }
  return true;
}

/**
 * Register a new login ID.
 * @param {string} loginId - The login ID to register.
 * @param {string} uid - The UID of the user.
 * @param {string} role - The user's role.
 * @param {string} email - The user's email.
 * @returns {Promise<void>}
 */
async function registerLoginId(loginId, uid, role, email) {
  const now = new Date();
  await adminDb.collection("login_id_registry").doc(loginId).create({
    uid,
    role,
    email,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

/**
 * Update an existing login ID (e.g., when user changes role or email).
 * @param {string} loginId - The login ID to update.
 * @param {Object} updates - Fields to update (role, email, uid).
 * @returns {Promise<void>}
 */
async function updateLoginId(loginId, updates) {
  await adminDb.collection("login_id_registry").doc(loginId).update({
    ...updates,
    updatedAt: new Date(),
  });
}

/**
 * Release a login ID (when user is deleted or login ID changes).
 * @param {string} loginId - The login ID to release.
 * @returns {Promise<void>}
 */
async function releaseLoginId(loginId) {
  await adminDb.collection("login_id_registry").doc(loginId).delete().catch(() => {});
}

/**
 * Check if a login ID exists and get its data.
 * @param {string} loginId - The login ID to check.
 * @returns {Promise<Object|null>} The registry entry or null if not found.
 */
async function getLoginIdEntry(loginId) {
  const doc = await adminDb.collection("login_id_registry").doc(loginId).get();
  if (!doc.exists) return null;
  return { loginId, ...doc.data() };
}

module.exports = {
  assertLoginIdAvailable,
  registerLoginId,
  updateLoginId,
  releaseLoginId,
  getLoginIdEntry,
  LOGIN_ID_REGISTRY_COLLECTION: "login_id_registry",
};