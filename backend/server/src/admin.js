"use strict";

const admin = require("firebase-admin");

// Firebase Admin SDK singleton. Mirrors backend/functions/src/utils/admin.ts
// with the addition of applicationDefault() credentials for a standalone host
// (no Cloud Functions runtime identity is available here).
//
// Emulator mode (local development only): when FIREBASE_AUTH_EMULATOR_HOST or
// FIRESTORE_EMULATOR_HOST is present, initialize with only a projectId and no
// credential — the emulators ignore credentials and the Admin SDK picks the
// emulator hosts up from the environment automatically.

const PROJECT_ID =
  process.env.FIREBASE_PROJECT_ID || "iti-attendance-system-dd901";

const emulatorMode = Boolean(
  process.env.FIREBASE_AUTH_EMULATOR_HOST || process.env.FIRESTORE_EMULATOR_HOST,
);

let adminApp;
if (admin.apps.length > 0) {
  adminApp = admin.apps[0];
} else if (emulatorMode) {
  adminApp = admin.initializeApp({ projectId: PROJECT_ID });
} else {
  adminApp = admin.initializeApp({
    credential: admin.credential.applicationDefault(),
    projectId: PROJECT_ID,
  });
}

const adminAuth = adminApp.auth();
const adminDb = adminApp.firestore();

module.exports = { admin, adminApp, adminAuth, adminDb };
