import {
  EmailAuthProvider,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updatePassword
} from 'firebase/auth';
import {
  Timestamp,
  doc,
  getDoc,
  setDoc
} from 'firebase/firestore';
import { auth, db } from '../../../firebase/client';
import { getCachedProfile } from '../../../firebase/session';
import { normalizeRole } from '../../../constants/roles';
import { callFunction, fromBackendStatus } from '../../../services/api';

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
  // First, check custom claims for role.
  let role = null;
  try {
    const token = await firebaseUser.getIdTokenResult();
    role = normalizeRole(token.claims?.role);
  } catch {
    // Fall through to Firestore profile.
  }

  // Read from role-specific collections.
  const collections = ['admins', 'principals', 'teachers', 'students'];
  let userSnap = null;
  for (const coll of ['admins', 'principals', 'teachers', 'students']) {
    const snap = await getDoc(doc(db, coll, firebaseUser.uid));
    if (snap.exists()) {
      userSnap = snap;
      break;
    }
  }

  if (!userSnap || !userSnap.exists()) {
    throw new Error(
      'Your account has no application profile. Ask the principal to create your account again.'
    );
  }

  const profileData = userSnap.data() || {};

  // Match backend role resolution: trusted custom claims take precedence, and
  // the role-specific document is the fallback.
  try {
    const token = await firebaseUser.getIdTokenResult();
    role = normalizeRole(token.claims?.role);
  } catch {
    // Fall through to the Firestore document.
  }
  if (!role) {
    role = normalizeRole(profileData.role);
  }
  if (!role) {
    throw new Error('Your account has an invalid role. Contact the principal.');
  }

  const backendStatus = String(profileData.status || 'INACTIVE').toUpperCase();
  if (backendStatus !== 'ACTIVE') {
    throw new Error(
      `Your account is ${fromBackendStatus(backendStatus).toLowerCase()}. Contact the principal.`
    );
  }

  const profile = {
    id: firebaseUser.uid,
    uid: firebaseUser.uid,
    email: profileData.email || firebaseUser.email || '',
    username: profileData.username || '',
    phone: profileData.phone || '',
    address: profileData.address || '',
    name: profileData.name || firebaseUser.displayName || 'User',
    role,
    backendRole: profileData.role,
    status: fromBackendStatus(backendStatus),
    backendStatus,
    studentId: role === 'student' ? firebaseUser.uid : null,
    teacherId: role === 'teacher' ? firebaseUser.uid : null,
    displayTeacherId: null,
    joiningYear: null,
    loginId: profileData.loginId || null,
    tradeId: '',
    trades: []
  };

  if (role === 'student') {
    // Student documents are keyed by studentKey (studentname_rollnumber)
    // with the Auth UID in the `uid` field. Resolve through the
    // authenticated backend getStudent API: it looks the student up
    // server-side by Auth UID and only ever returns the caller's own
    // record to a STUDENT caller. A direct Firestore list query here
    // (`students where uid == authUid`) fails security-rules evaluation
    // for `list` (resource is null), which blocked student login. The
    // direct document read remains as a legacy fallback for UID-keyed
    // student documents.
    let student = null;
    let studentDocId = null;
    try {
      const studentResult = await callFunction('getStudent', { studentUid: firebaseUser.uid });
      if (studentResult && typeof studentResult === 'object') {
        student = studentResult;
        studentDocId = studentResult.studentDocId || studentResult.studentKey || null;
      }
    } catch {
      // Fall through to the legacy direct read below.
    }
    if (!student) {
      const studentSnap = await getDoc(doc(db, 'students', firebaseUser.uid));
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
    const teacherSnap = await getDoc(doc(db, 'teachers', firebaseUser.uid));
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

  async loadUserProfile(firebaseUser) {
    try {
      return await readUserProfile(firebaseUser);
    } catch (err) {
      if (err instanceof Error && !err.code) throw err;
      throw friendlyAuthError(err);
    }
  },

  async logout() {
    try {
      await signOut(auth);
    } catch (err) {
      throw friendlyAuthError(err);
    }
  },

  async requestPasswordReset(email) {
    const value = String(email || '').trim();
    if (!value) throw new Error('Enter your email address.');
    try {
      await sendPasswordResetEmail(auth, value);
      return true;
    } catch (err) {
      if (err?.code === 'auth/user-not-found') {
        // Do not reveal whether an account exists.
        return true;
      }
      throw friendlyAuthError(err);
    }
  },

  async changePassword(currentPassword, nextPassword) {
    const user = auth.currentUser;
    if (!user?.email) throw new Error('You are not signed in.');
    try {
      const credential = EmailAuthProvider.credential(user.email, currentPassword);
      await reauthenticateWithCredential(user, credential);
      await updatePassword(user, nextPassword);
      return true;
    } catch (err) {
      throw friendlyAuthError(err);
    }
  },

  /**
   * Display-name self-service. Only ADMIN/PRINCIPAL are allowed by the
   * backend updateOwnProfile callable (teachers/students have their names
   * managed by the Administrator). The backend also syncs the Auth
   * displayName and users/{uid}.name atomically with role checks.
   */
  async updateDisplayName(name, role = null) {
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
  },

  /**
   * Self-service contact fields routed through the trusted backend
   * `updateOwnProfile` callable. Server-side policy:
   *   - ADMIN/PRINCIPAL: phone + home address
   *   - TEACHER: phone + home address (never display name)
   *   - STUDENT: no self-edit (backend rejects with permission-denied)
   * Uniqueness and normalization of phone numbers are enforced by the
   * backend against the cross-role phone index; direct Firestore writes to
   * these profile fields are denied by security rules.
   */
  async updateOwnProfileFields(fields = {}, role = null) {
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
  },

  /**
   * Phase 8: ADMIN self-service email change. Routed through the trusted
   * backend updateOwnProfile (ADMIN-only email field server-side), which
   * validates format/uniqueness and synchronizes Firebase Auth + Firestore
   * with rollback on failure. No other role may use this.
   */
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
  },

  /**
   * createStudent/createTeacher set Auth custom claims but do not create the
   * users/{uid} profile that backend authorization requires. The principal is
   * allowed by Firestore rules to create that profile.
   */
  async ensureUserProfile({ uid, name, email, role, status = 'ACTIVE' }) {
    if (!uid) throw new Error('Cannot create a profile without a user ID.');
    const ref = doc(db, 'users', uid);
    const existing = await getDoc(ref);
    if (existing.exists()) return existing.data();

    const now = Timestamp.now();
    const data = {
      uid,
      name,
      email: email || '',
      role,
      status: String(status || 'ACTIVE').toUpperCase(),
      createdAt: now,
      updatedAt: now
    };
    await setDoc(ref, data);
    return data;
  }
};
