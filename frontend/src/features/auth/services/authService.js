import {
  EmailAuthProvider,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
  updateProfile
} from 'firebase/auth';
import {
  Timestamp,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc
} from 'firebase/firestore';
import { auth, db } from '../../../firebase/client';
import { normalizeRole } from '../../../constants/roles';
import { fromBackendStatus } from '../../../services/api';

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
  const userSnap = await getDoc(doc(db, 'users', firebaseUser.uid));
  if (!userSnap.exists()) {
    throw new Error(
      'Your account has no application profile. Ask the principal to create your account again.'
    );
  }

  const data = userSnap.data() || {};
  // Match backend role resolution: trusted custom claims take precedence, and
  // the users/{uid} document is the fallback. (Firestore rules and Cloud
  // Functions use the same order.)
  let role = null;
  try {
    const token = await firebaseUser.getIdTokenResult();
    role = normalizeRole(token.claims?.role);
  } catch {
    // Fall through to the users document.
  }
  if (!role) {
    role = normalizeRole(data.role);
  }
  if (!role) {
    throw new Error('Your account has an invalid role. Contact the principal.');
  }

  const backendStatus = String(data.status || 'INACTIVE').toUpperCase();
  if (backendStatus !== 'ACTIVE') {
    throw new Error(
      `Your account is ${fromBackendStatus(backendStatus).toLowerCase()}. Contact the principal.`
    );
  }

  const profile = {
    id: firebaseUser.uid,
    uid: firebaseUser.uid,
    email: data.email || firebaseUser.email || '',
    username: data.email || firebaseUser.email || '',
    name: data.name || firebaseUser.displayName || 'User',
    role,
    backendRole: data.role,
    status: fromBackendStatus(backendStatus),
    backendStatus,
    studentId: role === 'student' ? firebaseUser.uid : null,
    teacherId: role === 'teacher' ? firebaseUser.uid : null,
    tradeId: '',
    batchId: '',
    trades: []
  };

  if (role === 'student') {
    const studentSnap = await getDoc(doc(db, 'students', firebaseUser.uid));
    if (!studentSnap.exists()) {
      throw new Error('Your student record is missing. Contact the principal.');
    }
    const student = studentSnap.data() || {};
    profile.name = student.name || profile.name;
    profile.email = student.email || profile.email;
    profile.username = student.email || profile.username;
    profile.roll = student.rollNumber || '';
    profile.rollNumber = student.rollNumber || '';
    profile.tradeId = student.tradeId || '';
    profile.batchId = student.batchId || '';
  }

  if (role === 'teacher') {
    const teacherSnap = await getDoc(doc(db, 'teachers', firebaseUser.uid));
    if (!teacherSnap.exists()) {
      throw new Error('Your teacher record is missing. Contact the principal.');
    }
    const teacher = teacherSnap.data() || {};
    profile.name = teacher.name || profile.name;
    profile.email = teacher.email || profile.email;
    profile.username = teacher.email || profile.username;
    profile.tradeId = teacher.tradeId || '';
    profile.batchId = teacher.batchId || '';
    profile.trades = profile.tradeId ? [profile.tradeId] : [];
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

  async updateDisplayName(name) {
    const user = auth.currentUser;
    if (!user) throw new Error('You are not signed in.');
    const value = String(name || '').trim();
    if (!value) throw new Error('Display name cannot be empty.');
    try {
      await updateProfile(user, { displayName: value });
      await updateDoc(doc(db, 'users', user.uid), {
        name: value,
        updatedAt: serverTimestamp()
      });
      return true;
    } catch (err) {
      if (err?.code?.startsWith('auth/')) throw friendlyAuthError(err);
      throw new Error(err?.message || 'Could not update your display name.');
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
