"use strict";

const fs = require("fs");
const nodePath = require("path");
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
  // Production (e.g. Render): credentials come from a service-account JSON
  // file whose path is in GOOGLE_APPLICATION_CREDENTIALS (Render Secret
  // Files mount at /etc/secrets/<filename>). Validate presence/shape up
  // front so a missing upload fails with guidance instead of a raw ADC
  // ENOENT. Never log file contents. NOTE: the Firebase Web API key
  // (AIza...) is NOT an Admin credential and cannot be used here.
  const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (credentialsPath) {
    if (!fs.existsSync(credentialsPath)) {
      throw new Error(
        `Firebase Admin credentials file not found at "${credentialsPath}". ` +
          `On Render, add a Secret File named "${nodePath.basename(credentialsPath)}" ` +
          `(it mounts at ${credentialsPath}) containing the service-account JSON key ` +
          `from Firebase Console > Project settings > Service accounts > Generate new private key, ` +
          `and make sure GOOGLE_APPLICATION_CREDENTIALS matches that path. ` +
          `Do not use the Firebase Web API key as an Admin credential.`,
      );
    }
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(credentialsPath, "utf8"));
    } catch {
      throw new Error(
        `Firebase Admin credentials file at "${credentialsPath}" is not valid JSON. ` +
          `Re-upload the service-account key JSON downloaded from Firebase Console ` +
          `(Project settings > Service accounts > Generate new private key).`,
      );
    }
    if (!parsed || parsed.type !== "service_account" || !parsed.private_key) {
      throw new Error(
        `File at "${credentialsPath}" is not a service-account key (expected JSON with ` +
          `"type": "service_account" and a private_key). Upload the Admin SDK key JSON ` +
          `from Firebase Console > Project settings > Service accounts > Generate new private key.`,
      );
    }
  }
  adminApp = admin.initializeApp({
    credential: admin.credential.applicationDefault(),
    projectId: PROJECT_ID,
  });
}

const adminAuth = adminApp.auth();
const adminDb = adminApp.firestore();

module.exports = { admin, adminApp, adminAuth, adminDb };
