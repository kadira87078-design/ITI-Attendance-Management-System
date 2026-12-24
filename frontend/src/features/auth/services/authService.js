import {
  signInWithEmailAndPassword,
  signOut
} from 'firebase/auth';
import {
  Timestamp,
  doc,
  getDoc,
  setDoc,
  query,
  where,
  orderBy,
  limit,
  collection,
  getDocs,
  updateDoc
} from 'firebase/firestore';
import { auth, db } from '../../../firebase/client';
import { getCachedProfile } from '../../../firebase/session';
import { normalizeRole } from '../../../constants/roles';
import { callFunction, fromBackendStatus } from '../../../services/api';
import { PROFILE_COLLECTION_BY_ROLE, COLLECTIONS } from '../../../firebase/collections';

const friendlyAuthError = (err) => {
  const code = String(err?.code || '');
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return new Error('Invalid email or password. Please try again.');
    case 'auth/invalid-email':
      return new Error('Enter a valid email address.');
    case 'auth/user-disabled':
      return new Error('This account has been disabled. Contact the principal.');
    case 'auth/too-many-requests':
      return new Error('Too many sign-in attempts. Please wait and try again.');
    case 'auth/network-request-failed':
    case 'auth/emulator-config-failed':
      return new Error('Cannot reach the Firebase Auth emulator. Is it running on port 9099?');
    case 'auth/requires-recent-login':
      return new Error('Please sign in again before changing your password.');
    default:
      return new Error(err?.message || 'Authentication failed. Please try again.');
  }
};

const readUserProfile = async (firebaseUser) => {
  let role = null;
  try {
    const token = await firebaseUser.getIdTokenResult();
    role = normalizeRole(token.claims?.role);
  } catch { /* fall through to profile probe */ }
  // Profile doc ID = Auth UID in role collection (approved schema).
  const candidates = [];
  const preferred = role ? PROFILE_COLLECTION_BY_ROLE[role] : null;
  if (preferred) candidates.push([preferred, role]);
  for (const [r, c] of Object.entries(PROFILE_COLLECTION_BY_ROLE)) {
    if (!candidates.some(([, rr]) => rr === r)) candidates.push([c, r]);
  }
  let userSnap = null;
  for (const [collectionName, r] of candidates) {
    try {
      const snap = await getDoc(doc(db, collectionName, firebaseUser.uid));
      if (snap.exists()) { userSnap = snap; role = role || r; break; }
    } catch { /* rules deny non-own collections; keep probing */ }
  }
  if (!userSnap) {
    throw new Error('Your account has no application profile. Ask the principal to create your account again.');
  }
  const data = userSnap.data() || {};
  if (!role) throw new Error('Your account has an invalid role. Contact the principal.');
  const backendStatus =
    typeof data.isActive === 'boolean' ? (data.isActive ? 'ACTIVE' : 'INACTIVE')
    : String(data.status || 'INACTIVE').toUpperCase();
  if (backendStatus !== 'ACTIVE') {
    throw new Error(
      `Your account is ${backendStatus.toLowerCase()}. Contact the principal.`
    );
  }

  const profile = {
    id: firebaseUser.uid,
    uid: firebaseUser.uid,
    email: data.email || firebaseUser.email || '',
    username: data.username || '',
    phone: data.phone || '',
    address: data.address || '',
    name: data.name || firebaseUser.displayName || 'User',
    role,
    backendRole: role.toUpperCase(),
    status: fromBackendStatus(backendStatus),
    studentId: role === 'student' ? firebaseUser.uid : null,
    teacherId: role === 'teacher' ? firebaseUser.uid : null,
    displayTeacherId: null,
    joiningYear: null,
    loginId: data.loginId || null,
    tradeId: '',
    trades: []
  };

  if (role === 'student') {
    // Student documents are keyed by studentKey (studentname_rollnumber) with the
    // Auth UID in the `uid` field. Resolve through the authenticated backend
    // getStudent API: it looks the student up server-side by Auth UID and only
    // ever returns the caller's own record to a STUDENT caller. A direct Firestore
    // list query here (`students where uid == authUid`) fails security-rules
    // evaluation for `list` (resource is null), which blocked student login. The
    // direct document read remains as a legacy fallback for UID-keyed student
    // documents.
    let student = null;
    let studentDocId = null;
    try {
      const data = await callFunction('getStudent', { studentUid: firebaseUser.uid });
      if (data && typeof data === 'object') {
        student = data;
        studentDocId = data.studentDocId || data.studentKey || null;
      }
    } catch {
      // Fall through to the legacy direct read below.
    }
    if (!student) {
      const studentSnap = await getDoc(doc(db, COLLECTIONS.STUDENTS, firebaseUser.uid));
      if (!studentSnap.exists()) {
        throw new Error('Your student record is missing. Contact the principal.');
      }
      student = studentSnap.data() || {};
      studentDocId = studentSnap.id;
    }
    profile.studentId = studentDocId || firebaseUser.uid;
    profile.studentDocId = profile.studentId;
    profile.studentKey = profile.studentId;
    profile.name = student.name || profile.name;
    profile.email = student.email || profile.email;
    profile.username = student.username || profile.username;
    profile.roll = student.rollNumber || '';
    profile.rollNumber = student.rollNumber || '';
    profile.tradeId = student.tradeId || '';
    profile.phone = student.phone || profile.phone;
    profile.address = student.address || profile.address;
    profile.dateOfBirth = student.dateOfBirth || '';
    profile.admissionDate = student.admissionDate || '';
    profile.parentGuardianName = student.parentGuardianName || '';
    profile.parentGuardianPhone = student.parentGuardianPhone || '';
    profile.loginId = student.loginId || profile.loginId;
    // Mirror the teacher branch: TradesPage/TradeDetailPage scope a
    // student's visible trades from profile.trades, so it must be populated
    // from the assigned tradeId (empty when unassigned).
    profile.trades = profile.tradeId ? [String(profile.tradeId).trim().toUpperCase()] : [];
  }

  if (role === 'teacher') {
    const teacherSnap = await getDoc(doc(db, COLLECTIONS.TEACHERS, firebaseUser.uid));
    if (!teacherSnap.exists()) {
      throw new Error('Your teacher record is missing. Contact the principal.');
    }
    const teacher = teacherSnap.data() || {};
    profile.name = teacher.name || profile.name;
    profile.email = teacher.email || profile.email;
    profile.username = teacher.username || profile.username;
    profile.displayTeacherId = teacher.teacherId || null;
    profile.joiningYear =
      teacher.joiningYear ||
      (/^\d{4}-\d{2}-\d{2}$/.test(String(teacher.joiningDate || '').trim())
        ? Number(String(teacher.joiningDate).trim().slice(0, 4))
        : null);
    profile.loginId = teacher.loginId || profile.loginId;
    profile.tradeId = teacher.tradeId || '';
    profile.phone = teacher.phone || profile.phone;
    profile.address = teacher.address || profile.address;
    profile.joiningDate = teacher.joiningDate || '';
    profile.designation = teacher.designation || '';
    profile.trades = profile.tradeId ? [String(profile.tradeId).trim().toUpperCase()] : [];
  }

  return profile;
};

/**
 * Verify a Login ID against the backend registry.
 * The Login ID must resolve to a valid Firebase Auth UID through the
 * secure backend `verifyLoginId` callable.
 *
 * @param {string} loginId - The Login ID to verify (e.g. '9601ELEC@LMIT', 'ELECTRICAL15062026@LMIT', 'PRINCIPAL001@LMIT')
 * @returns {Object} - Verification result with uid, role, and status
 */
async function verifyLoginId(loginId) {
  if (!loginId || typeof loginId !== 'string') {
    throw new Error('Invalid Login ID format.');
  }

  const trimmedLoginId = loginId.trim();
  
  // Student Login ID format: RollNumber + Trade + @LMIT
  // Teacher Login ID format: Trade + DDMMYYYY + @LMIT
  
  let credential;
  try {
    credential = await callFunction('verifyLoginId', { loginId: trimmedLoginId });
    return {
      valid: true,
      uid: credential.uid,
      role: credential.role,
      loginId: credential.loginId,
      email: credential.email || null,
      message: 'Login ID verified successfully.'
    };
  } catch (err) {
    // Provide specific error messages based on the error
    const errorMessage = err instanceof Error ? err.message : 'Unknown error';
    return {
      valid: false,
      uid: null,
      role: null,
      loginId: trimmedLoginId,
      message: errorMessage
    };
  }
}

/**
 * Attempt to login using Login ID + Password.
 * Two-stage flow:
 *   Stage 1 (backend): verifyLoginId resolves the Login ID to the account
 *   (uid, role, email) via login_id_registry + the active profile.
 *   Stage 2 (Firebase Auth, client): sign in with the resolved email and
 *   the supplied password via signInWithEmailAndPassword. Firebase Auth
 *   performs the actual password verification (never bypassed).
 *
 * @param {string} loginId - The Login ID (e.g. '9601ELEC@LMIT' or 'ELECTRICAL15062026@LMIT')
 * @param {string} password - The user's password
 * @returns {Object} - Login result
 */
async function loginIdLogin(loginId, password) {
  if (!loginId || !password) {
    throw new Error('Login ID and password are required.');
  }

  // Stage 1: verify the Login ID through the backend first
  const verification = await verifyLoginId(loginId);
  
  if (!verification.valid) {
    throw new Error(verification.message || 'Invalid Login ID.');
  }
  if (!verification.email) {
    throw new Error('Login ID resolved without an email. Contact the administrator.');
  }

  // Stage 2: Firebase Auth password verification using the resolved email.
  try {
    const credential = await signInWithEmailAndPassword(
      auth,
      verification.email,
      password
    );
    return {
      success: true,
      uid: credential.user.uid,
      role: verification.role,
      message: 'Login successful.'
    };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : 'Login failed';
    // If password is wrong, Firebase Auth throws (e.g. auth/wrong-password).
    throw new Error(errorMessage);
  }
}

/**
 * Display-name self-service. Only ADMIN/PRINCIPAL are allowed by the
 * backend updateOwnProfile callable.
 */
async function updateDisplayName(name, role = null) {
  const user = auth.currentUser;
  if (!user) throw new Error('You are not signed in.');
  // Defence-in-depth (server enforces authoritatively): display-name
  // self-editing is ADMIN/PRINCIPAL only.
  const effectiveRole = String(role || getCachedProfile()?.role || '').toLowerCase();
  if (effectiveRole && !['admin', 'principal'].includes(effectiveRole)) {
    throw new Error('Your display name cannot be edited directly. Please contact your administrator for assistance.');
  }
  const value = String(name || '').trim();
  if (!value) throw new Error('Display name cannot be empty.');
  try {
    return await callFunction('updateOwnProfile', { name: value });
  } catch (err) {
    throw new Error(err?.message || 'Could not update your display name.');
  }
}

/**
 * Self-service contact fields routed through the trusted backend
 * `updateOwnProfile` callable.
 */
async function updateOwnProfileFields(fields = {}, role = null) {
  const user = auth.currentUser;
  if (!user) throw new Error('You are not signed in.');
  const effectiveRole = role || user.role || '';
  if (!['admin', 'principal', 'teacher'].includes(String(effectiveRole).toLowerCase())) {
    throw new Error('Your contact details cannot be edited directly. Please contact your administrator for assistance.');
  }
  const payload = {};
  if (typeof fields.phone === 'string') payload.phone = fields.phone.trim();
  if (typeof fields.address === 'string') payload.address = fields.address.trim();
  if (!Object.keys(payload).length) return null;
  try {
    return await callFunction('updateOwnProfile', payload);
  } catch (err) {
    throw new Error(err?.message || 'Could not update your contact details.');
  }
}

export const authService = {
  async login(email, password) {
    try {
      const credential = await signInWithEmailAndPassword(
        auth,
        String(email || '').trim(),
        String(password || '')
      );
      return credential;
    } catch (err) {
      throw friendlyAuthError(err);
    }
  },

  async loginId(loginId, password) {
    try {
      return await loginIdLogin(loginId, password);
    } catch (err) {
      throw friendlyAuthError(err);
    }
  },

  async loadUserProfile(firebaseUser) {
    try {
      return await readUserProfile(firebaseUser);
    } catch (err) {
      if (err instanceof Error && !err.code) throw err;
      throw friendlyAuthError(err);
    }
  },

  logout() {
    try {
      return signOut(auth);
    } catch (err) {
      throw friendlyAuthError(err);
    }
  },

  // ADMIN password reset via email OTP (Forgot Password flow). The OTP is
  // generated and verified by the backend; it is never exposed here.
  async requestAdminPasswordReset(email) {
    const value = String(email || '').trim();
    if (!value) throw new Error('Enter your email address.');
    try {
      return await callFunction('requestAdminPasswordReset', { email: value });
    } catch (err) {
      throw new Error(err?.message || 'Could not request a reset code. Please try again.');
    }
  },

  async verifyAdminPasswordResetOtp(email, otp) {
    const value = String(email || '').trim();
    const code = String(otp || '').trim();
    if (!value) throw new Error('Enter your email address.');
    if (!code) throw new Error('Enter the OTP you received.');
    try {
      return await callFunction('verifyAdminPasswordResetOtp', { email: value, otp: code });
    } catch (err) {
      throw new Error(err?.message || 'OTP verification failed. Please try again.');
    }
  },

  async completeAdminPasswordReset(email, newPassword, confirmNewPassword) {
    const value = String(email || '').trim();
    if (!value) throw new Error('Enter your email address.');
    if (!newPassword || typeof newPassword !== 'string') throw new Error('Enter a new password.');
    if (!confirmNewPassword || typeof confirmNewPassword !== 'string') throw new Error('Confirm the new password.');
    try {
      return await callFunction('completeAdminPasswordReset', {
        email: value,
        newPassword,
        confirmNewPassword
      });
    } catch (err) {
      throw new Error(err?.message || 'Could not reset the password. Please try again.');
    }
  },

  async updateDisplayName(name, role = null) {
    try {
      return await updateDisplayName(name, role);
    } catch (err) {
      throw friendlyAuthError(err);
    }
  },

  async updateOwnProfileFields(fields, role = null) {
    try {
      return await updateOwnProfileFields(fields, role);
    } catch (err) {
      throw friendlyAuthError(err);
    }
  },

  // Ported from local lineage (Phase 5 reconciliation): ADMIN self-email
  // change via the backend `updateOwnProfile` callable, which validates
  // format/uniqueness and synchronizes Auth + Firestore with rollback.
  async updateOwnEmail(email, role = null) {
    const user = auth.currentUser;
    if (!user) throw new Error('You are not signed in.');
    const effectiveRole = String(role || getCachedProfile()?.role || '').toLowerCase();
    if (effectiveRole && effectiveRole !== 'admin') {
      throw new Error('Only administrators can change their own email address here. Contact your administrator.');
    }
    const value = String(email || '').trim();
    if (!value) throw new Error('Enter your new email address.');
    try {
      return await callFunction('updateOwnProfile', { email: value });
    } catch (err) {
      throw new Error(err?.message || 'Could not update your email address.');
    }
  }
};