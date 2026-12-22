import { auth, db } from './client';
import { doc, getDoc } from 'firebase/firestore';
import { normalizeRole } from '../constants/roles';
import { PROFILE_COLLECTION_BY_ROLE } from './collections';

let cachedProfile = null;

export const setSessionProfile = (profile) => {
  cachedProfile = profile;
};

export const clearSessionProfile = () => {
  cachedProfile = null;
};

export const getCachedProfile = () => cachedProfile;

export const getSessionUid = () => auth.currentUser?.uid || null;

/**
 * Role of the signed-in user, used by services that read Firestore directly.
 * Prefers the profile cached by AuthProvider, then custom claims, then the
 * role-specific Firestore document (admins/{uid}, principals/{uid},
 * teachers/{uid}, students/{uid}).
 */
export const getSessionRole = async () => {
  if (cachedProfile?.role) return cachedProfile.role;

  const firebaseUser = auth.currentUser;
  if (!firebaseUser) return null;

  try {
    const token = await firebaseUser.getIdTokenResult();
    const claimRole = normalizeRole(token.claims?.role);
    if (claimRole) return claimRole;
  } catch {
    // Fall through to the Firestore profile.
  }

<  for (const [roleName, collectionName] of Object.entries(PROFILE_COLLECTION_BY_ROLE)) {
    try {
      const snap = await getDoc(doc(db, collectionName, firebaseUser.uid));
      if (snap.exists()) return roleName;
    } catch { /* non-own collection denied; keep probing */ }
  }
  return null;
};
