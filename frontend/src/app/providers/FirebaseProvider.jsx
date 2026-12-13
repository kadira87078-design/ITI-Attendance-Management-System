import { createContext, useContext } from 'react';
import {
  app,
  auth,
  db,
  functions,
  storage,
  usingFirebaseEmulators
} from '../../firebase/client';

const FirebaseContext = createContext(null);

export const FirebaseProvider = ({ children }) => (
  <FirebaseContext.Provider
    value={{ app, auth, db, functions, storage, usingFirebaseEmulators }}
  >
    {children}
  </FirebaseContext.Provider>
);

export const useFirebase = () => {
  const ctx = useContext(FirebaseContext);
  if (!ctx) throw new Error('useFirebase must be used within FirebaseProvider');
  return ctx;
};
