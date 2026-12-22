import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth } from '../../firebase/client';
import { clearSessionProfile, setSessionProfile } from '../../firebase/session';
import { authService } from '../../features/auth/services/authService';
import { canDo } from '../../constants/permissions';

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [initializing, setInitializing] = useState(true);
  const [sessionError, setSessionError] = useState('');
  const profileUidRef = useRef(null);

  useEffect(() => {
    let alive = true;

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!alive) return;

      if (!firebaseUser) {
        profileUidRef.current = null;
        clearSessionProfile();
        setUser(null);
        setInitializing(false);
        return;
      }

      if (profileUidRef.current === firebaseUser.uid) {
        setInitializing(false);
        return;
      }

      try {
        const profile = await authService.loadUserProfile(firebaseUser);
        if (!alive) return;
        profileUidRef.current = firebaseUser.uid;
        setSessionProfile(profile);
        setUser(profile);
        setSessionError('');
      } catch (err) {
        if (!alive) return;
        profileUidRef.current = null;
        clearSessionProfile();
        setUser(null);
        setSessionError(err.message || 'Could not load your account profile.');
        try {
          await authService.logout();
        } catch {
          /* ignore */
        }
      } finally {
        if (alive) setInitializing(false);
      }
    });

    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  const login = useCallback(async (email, password) => {
    setSessionError('');
    let credential;
    try {
      credential = await authService.login(email, password);
      const profile = await authService.loadUserProfile(credential.user);
      profileUidRef.current = credential.user.uid;
      setSessionProfile(profile);
      setUser(profile);
      setSessionError('');
      return profile;
    } catch (err) {
      clearSessionProfile();
      profileUidRef.current = null;
      setUser(null);
      if (credential?.user) {
        try {
          await authService.logout();
        } catch {
          /* ignore */
        }
      }
      throw err;
    }
  }, []);

  // Login ID + password login: stage 1 resolves the Login ID via the
  // backend (verifyLoginId), stage 2 verifies the password through
  // Firebase Auth (authService.loginId). Role comes from the verified
  // profile/claims, never from the frontend.
  const loginWithLoginId = useCallback(async (loginId, password) => {
    setSessionError('');
    try {
      await authService.loginId(loginId, password);
      const firebaseUser = auth.currentUser;
      if (!firebaseUser) throw new Error('Invalid login ID or password. Please try again.');
      const profile = await authService.loadUserProfile(firebaseUser);
      profileUidRef.current = firebaseUser.uid;
      setSessionProfile(profile);
      setUser(profile);
      setSessionError('');
      return profile;
    } catch (err) {
      clearSessionProfile();
      profileUidRef.current = null;
      setUser(null);
      try {
        await authService.logout();
      } catch {
        /* ignore */
      }
      throw err;
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      await authService.logout();
    } finally {
      profileUidRef.current = null;
      clearSessionProfile();
      setUser(null);
    }
  }, []);

  const refreshUser = useCallback(async () => {
    if (!auth.currentUser) return null;
    const profile = await authService.loadUserProfile(auth.currentUser);
    profileUidRef.current = auth.currentUser.uid;
    setSessionProfile(profile);
    setUser(profile);
    return profile;
  }, []);

  const can = useCallback((permission) => canDo(user?.role, permission), [user]);

  return (
    <AuthContext.Provider
      value={{
        user,
        role: user?.role || null,
        initializing,
        sessionError,
        setSessionError,
        login,
        loginWithLoginId,
        logout,
        refreshUser,
        can
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
};
