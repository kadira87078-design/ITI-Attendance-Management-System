import { auth, db } from './client';
import { doc, getDoc } from 'firebase/firestore';
import { normalizeRole } from '../constants/roles';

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
 * users/{uid} document.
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

  try {
    const snap = await getDoc(doc(db, 'users', firebaseUser.uid));
    if (!snap.exists()) return null;
    return normalizeRole(snap.data()?.role);
  } catch {
    return null;
  }
};
