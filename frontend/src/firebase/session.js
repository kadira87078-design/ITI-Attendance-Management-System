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

  // Check role-specific collections in priority order.
  const collections = ['admins', 'principals', 'teachers', 'students'];
  for (const coll of ['admins', 'principals', 'teachers', 'students']) {
    try {
      const snap = await getDoc(doc(db, coll, firebaseUser.uid));
      if (snap.exists()) {
        return normalizeRole(snap.data()?.role);
      }
    } catch {
      // Ignore errors and try next collection.
    }
  }

  return null;
};
