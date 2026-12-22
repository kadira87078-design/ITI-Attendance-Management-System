"use strict";
// Approved Firestore collections (exact spelling/capitalization), (default) DB.
const COLLECTIONS = {
  ADMIN: "admins",
  PRINCIPAL: "Principals",
  TEACHER: "Teachers",
  STUDENT: "Students",
};
const ROLE_BY_COLLECTION = Object.fromEntries(
  Object.entries(COLLECTIONS).map(([r, c]) => [c, r]),
);
const ALL_PROFILE_COLLECTIONS = Object.values(COLLECTIONS);
function profileCollectionForRole(role) {
  return COLLECTIONS[String(role || "").toUpperCase()] || null;
}
function tradeCollection() { return "Trades"; }
function holidayCollection() { return "Holidays"; }
// Resolve a profile doc by Auth UID: try claimed-role collection first, then others.
async function findProfile(adminDb, uid, preferredRole) {
  if (!uid) return null;
  const order = [];
  const pref = profileCollectionForRole(preferredRole);
  if (pref) order.push(pref);
  for (const c of ALL_PROFILE_COLLECTIONS) if (!order.includes(c)) order.push(c);
  for (const collectionName of order) {
    const snap = await adminDb.collection(collectionName).doc(uid).get();
    if (snap.exists) {
      return { collectionName, role: ROLE_BY_COLLECTION[collectionName], ref: snap.ref, snap, data: snap.data() || {} };
    }
  }
  return null;
}
module.exports = { COLLECTIONS, ROLE_BY_COLLECTION, ALL_PROFILE_COLLECTIONS, profileCollectionForRole, tradeCollection, holidayCollection, findProfile };
