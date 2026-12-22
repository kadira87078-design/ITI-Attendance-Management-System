/**
 * Login ID Registry for Cloud Functions.
 *
 * Centralized registry for unique login identifiers across all roles.
 * Document ID = loginId, data = { uid, role, email, createdAt, updatedAt }
 *
 * This replaces the old username/loginId uniqueness checks that queried
 * the users collection. All role-specific collections now share a single
 * login_id_registry for global uniqueness enforcement.
 */

import * as admin from "firebase-admin";
import { adminDb } from "./admin";

const LOGIN_ID_REGISTRY_COLLECTION = "login_id_registry";

/**
 * Check if a login ID is available (not registered).
 * @param {string} loginId - The login ID to check.
 * @param {string} [excludeUid] - UID to exclude from the check (for updates).
 * @returns {Promise<boolean>} True if available.
 */
export async function assertLoginIdAvailable(
  loginId: string,
  excludeUid: string | null = null,
): Promise<boolean> {
  const doc = await adminDb.collection(LOGIN_ID_REGISTRY_COLLECTION).doc(loginId).get();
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
export async function registerLoginId(
  loginId: string,
  uid: string,
  role: string,
  email: string,
): Promise<void> {
  const now = admin.firestore.Timestamp.now();
  await adminDb.collection(LOGIN_ID_REGISTRY_COLLECTION).doc(loginId).create({
    uid,
    role,
    email,
    createdAt: now,
    updatedAt: now,
  });
}

/**
 * Update an existing login ID (e.g., when user changes role or email).
 * @param {string} loginId - The login ID to update.
 * @param {Object} updates - Fields to update (role, email, uid).
 * @returns {Promise<void>}
 */
export async function updateLoginId(
  loginId: string,
  updates: Record<string, unknown>,
): Promise<void> {
  await adminDb.collection(LOGIN_ID_REGISTRY_COLLECTION).doc(loginId).update({
    ...updates,
    updatedAt: admin.firestore.Timestamp.now(),
  });
}

/**
 * Release a login ID (when user is deleted or login ID changes).
 * @param {string} loginId - The login ID to release.
 * @returns {Promise<void>}
 */
export async function releaseLoginId(loginId: string): Promise<void> {
  await adminDb
    .collection(LOGIN_ID_REGISTRY_COLLECTION)
    .doc(loginId)
    .delete()
    .catch(() => {});
}

/**
 * Check if a login ID exists and get its data.
 * @param {string} loginId - The login ID to check.
 * @returns {Promise<Object|null>} The registry entry or null if not found.
 */
export async function getLoginIdEntry(loginId: string): Promise<{
  loginId: string;
  uid: string;
  role: string;
  email: string;
  createdAt: admin.firestore.Timestamp;
  updatedAt: admin.firestore.Timestamp;
} | null> {
  const doc = await adminDb.collection(LOGIN_ID_REGISTRY_COLLECTION).doc(loginId).get();
  if (!doc.exists) return null;
  const data = doc.data() as {
    uid: string;
    role: string;
    email: string;
    createdAt: admin.firestore.Timestamp;
    updatedAt: admin.firestore.Timestamp;
  };
  return { loginId, ...data };
}

export { LOGIN_ID_REGISTRY_COLLECTION };