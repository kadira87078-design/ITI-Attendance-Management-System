#!/usr/bin/env node
/**
 * repair-admin-profile.cjs
 *
 * MINIMAL, Firestore-ONLY repair for the missing ADMIN profile of
 * admin@1234.com (UID uXkvnuzWCAbvWueKncEJZTSsBrl2).
 *
 * It creates ONLY the document users/uXkvnuzWCAbvWueKncEJZTSsBrl2.
 * It performs NO Firebase Auth writes (no createUser/updateUser/
 * setCustomUserClaims/deleteUser), does not change any password or claim,
 * and touches no other document or account.
 *
 * Safety:
 *  - FIREBASE_PROJECT_ID is REQUIRED and must equal iti-attendance-system-dd901.
 *  - Refuses to run against the Firebase emulators (production repair only).
 *  - Aborts if users/{uid} already exists (never overwrites).
 *  - Write is gated behind APPLY=1; without it this is a read-only dry run.
 *  - If the Auth display name is empty, it shows a proposed fallback and
 *    requires explicit CONFIRM_DISPLAY_NAME rather than inventing a name.
 *
 * Usage:
 *   $env:GOOGLE_APPLICATION_CREDENTIALS="<service-account-or-adc>"
 *   $env:FIREBASE_PROJECT_ID="iti-attendance-system-dd901"
 *   node scripts/repair-admin-profile.cjs                        # dry run (no write)
 *   $env:APPLY="1"; node scripts/repair-admin-profile.cjs         # create the doc
 */

const admin = require("firebase-admin");

const EMAIL = "admin@1234.com";
const EXPECTED_UID = "uXkvnuzWCAbvWueKncEJZTSsBrl2";
const EXPECTED_PROJECT = "iti-attendance-system-dd901";
const APPLY = process.env.APPLY === "1";

function fail(msg, code = 1) {
  console.error("ABORT: " + msg);
  process.exit(code);
}

(async () => {
  // --- Requirement 4: project must be explicitly supplied and correct. ---
  const projectId = process.env.FIREBASE_PROJECT_ID;
  if (!projectId) fail("FIREBASE_PROJECT_ID is not set. Refusing to default to production.", 2);
  if (projectId !== EXPECTED_PROJECT)
    fail(`FIREBASE_PROJECT_ID is "${projectId}", expected "${EXPECTED_PROJECT}". No changes made.`, 2);

  // Production-only: never target emulators.
  if (process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST)
    fail("Emulator host variables are set; this is a production-only repair. No changes made.", 2);

  admin.initializeApp({
    credential: admin.credential.applicationDefault(),
    projectId,
  });

  const auth = admin.auth();
  const db = admin.firestore();
  const docRef = db.doc("users/" + EXPECTED_UID);

  // --- Read-only pre-check: resolve the Auth account and confirm identity. ---
  let before;
  try {
    before = await auth.getUserByEmail(EMAIL);
  } catch (e) {
    fail(`Could not read Auth user ${EMAIL} (${e.code || e.message}). No changes made.`, 2);
  }

  if (before.uid !== EXPECTED_UID)
    fail(`Resolved UID ${before.uid} != expected ${EXPECTED_UID}. Wrong account; no changes made.`, 2);

  console.log("PROJECT=" + projectId);
  console.log("TARGET_PATH=users/" + EXPECTED_UID);
  console.log("AUTH_EMAIL=" + before.email);
  console.log("EMAIL_VERIFIED=" + before.emailVerified + " (not modified)");
  console.log("DISABLED=" + before.disabled + " (not modified)");
  console.log("DISPLAY_NAME=" + JSON.stringify(before.displayName));
  console.log("CUSTOM_CLAIMS_BEFORE=" + JSON.stringify(before.customClaims) + " (not modified)");

  // --- Requirement 5: verify display name; never invent silently. ---
  let name;
  if (before.displayName && before.displayName.trim()) {
    name = before.displayName;
  } else {
    const proposed = "Administrator";
    const confirm = process.env.CONFIRM_DISPLAY_NAME;
    if (!confirm || !confirm.trim()) {
      console.log("AUTH DISPLAY_NAME IS EMPTY.");
      console.log("Proposed fallback name: " + proposed);
      console.log("Refusing to invent a name. Re-run with CONFIRM_DISPLAY_NAME=" +
        proposed + " (or your exact name) to explicitly confirm it.");
      process.exit(3);
    }
    name = confirm.trim();
    console.log("Using CONFIRMED display name: " + name);
  }

  // --- Requirement 7: abort if the document already exists (no overwrite). ---
  const snap = await docRef.get();
  if (snap.exists) {
    console.log("EXISTS_BEFORE=true");
    fail("users/" + EXPECTED_UID + " already exists; refusing to overwrite. No changes made.", 2);
  }
  console.log("EXISTS_BEFORE=false (safe to create)");

  // --- Build the exact 8-field payload (Timestamps for createdAt/updatedAt). ---
  const now = admin.firestore.Timestamp.now();
  const payload = {
    uid: EXPECTED_UID,
    email: before.email,
    name,
    loginId: before.email,
    role: "ADMIN",
    status: "ACTIVE",
    createdAt: now,
    updatedAt: now,
  };

  const payloadView = {
    uid: payload.uid,
    email: payload.email,
    name: payload.name,
    loginId: payload.loginId,
    role: payload.role,
    status: payload.status,
    createdAt: { seconds: payload.createdAt.seconds, nanoseconds: payload.createdAt.nanoseconds },
    updatedAt: { seconds: payload.updatedAt.seconds, nanoseconds: payload.updatedAt.nanoseconds },
  };
  console.log("PROPOSED_PAYLOAD=" + JSON.stringify(payloadView, null, 2));

  // --- Requirements 8/9: dry run unless APPLY=1. ---
  if (!APPLY) {
    console.log("DRY RUN: no write performed. Re-run with $env:APPLY=\"1\" to create the document.");
    process.exit(0);
  }

  // --- Requirement 1: create ONLY this one document, atomically, no overwrite. ---
  await docRef.create(payload); // throws ALREADY_EXISTS if it appeared; never .set/.update

  // --- Requirement 6: verify all 8 fields + timestamp types explicitly. ---
  const after = await docRef.get();
  const d = after.data() || {};
  const Ts = admin.firestore.Timestamp;
  const checks = {
    exists: after.exists === true,
    uid: d.uid === payload.uid,
    email: d.email === payload.email,
    name: d.name === payload.name,
    loginId: d.loginId === payload.loginId,
    role: d.role === payload.role,
    status: d.status === payload.status,
    createdAt_isTimestamp: d.createdAt instanceof Ts,
    createdAt_equalsWritten: d.createdAt instanceof Ts && d.createdAt.isEqual(payload.createdAt),
    updatedAt_isTimestamp: d.updatedAt instanceof Ts,
    updatedAt_equalsWritten: d.updatedAt instanceof Ts && d.updatedAt.isEqual(payload.updatedAt),
  };
  const FIELDS_OK = Object.values(checks).every(Boolean);

  // Auth must be completely unchanged (read-only re-check).
  const nowAuth = await auth.getUser(EXPECTED_UID);
  const AUTH_UNCHANGED =
    nowAuth.uid === before.uid &&
    JSON.stringify(nowAuth.customClaims) === JSON.stringify(before.customClaims) &&
    nowAuth.disabled === before.disabled &&
    nowAuth.emailVerified === before.emailVerified;

  console.log("AFTER_EXISTS=" + after.exists);
  console.log("FIELDS_OK=" + FIELDS_OK);
  if (!FIELDS_OK) console.log("FIELD_CHECKS=" + JSON.stringify(checks, null, 2));
  console.log("AUTH_UNCHANGED=" + AUTH_UNCHANGED);

  if (!FIELDS_OK || !AUTH_UNCHANGED) {
    console.log("ROLLBACK (only if you decide to undo): delete users/" + EXPECTED_UID +
      " via Admin SDK, and only if it still matches the payload above and did not exist before.");
    process.exit(4);
  }
  console.log("SUCCESS: created users/" + EXPECTED_UID + " only. No Auth writes; no other documents modified.");
})().catch((e) => {
  console.error("FAILED (no Auth writes made):", e.code || e.message);
  process.exit(1);
});
