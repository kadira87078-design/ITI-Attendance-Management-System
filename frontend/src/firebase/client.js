import { getApp, getApps, initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import { getFunctions, connectFunctionsEmulator } from 'firebase/functions';
import { getStorage, connectStorageEmulator } from 'firebase/storage';
import {
  firebaseConfig,
  useEmulators,
  emulatorHost,
  emulatorPorts,
  FUNCTIONS_REGION
} from './config';

// Initialize the Firebase app exactly once, even with Vite HMR or StrictMode.
export const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const db = getFirestore(app);
export const functions = getFunctions(app, FUNCTIONS_REGION);
export const storage = getStorage(app);

const CONNECTED_KEY = '__lmti_firebase_emulators_connected__';

if (useEmulators && !globalThis[CONNECTED_KEY]) {
  connectAuthEmulator(auth, `http://${emulatorHost}:${emulatorPorts.auth}`, {
    disableWarnings: true
  });
  connectFirestoreEmulator(db, emulatorHost, emulatorPorts.firestore);
  connectFunctionsEmulator(functions, emulatorHost, emulatorPorts.functions);
  connectStorageEmulator(storage, emulatorHost, emulatorPorts.storage);
  globalThis[CONNECTED_KEY] = true;
}

export const usingFirebaseEmulators = useEmulators;
