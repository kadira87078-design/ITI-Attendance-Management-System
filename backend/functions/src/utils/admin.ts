import * as admin from "firebase-admin";

// ---------------------------------------------------------------------------
// Firebase Admin SDK singleton
// ---------------------------------------------------------------------------
// The Admin SDK is initialized exactly once for the entire Cloud Functions
// process. Every module that needs privileged access imports from here.
//
// NOTE: Admin SDK bypasses Firestore Security Rules. Functions using it must
// perform their own authorization checks (see utils/permissions.ts).
//
// Emulator connection (local development only):
//   The Admin SDK automatically targets the emulators when the following
//   environment variables are set (firebase emulators:start sets them):
//     FIREBASE_AUTH_EMULATOR_HOST   e.g. localhost:9099
//     FIRESTORE_EMULATOR_HOST       e.g. localhost:8080
//     STORAGE_EMULATOR_HOST         e.g. localhost:9199
// Do NOT call adminAuth.useEmulator() here: Firebase Admin SDK v12 reads the
// environment variables above automatically.
// ---------------------------------------------------------------------------

export function initializeFirebaseAdmin(): admin.app.App {
  if (admin.apps.length > 0) {
    return admin.apps[0] as admin.app.App;
  }
  return admin.initializeApp();
}

export const adminApp = initializeFirebaseAdmin();
export const adminAuth = adminApp.auth();
export const adminDb = adminApp.firestore();
