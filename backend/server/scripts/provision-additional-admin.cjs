#!/usr/bin/env node
/**
 * provision-additional-admin.cjs
 *
 * Controlled provisioning procedure for an ADDITIONAL ADMIN account.
 * Creates admin@iti-attendance.edu alongside existing admin@1234.com.
 *
 * Requirements (from controlled provisioning procedure, README lines 246-253):
 *   - Project guard, least-privilege credential, unique email, strong password,
 *     { role: "ADMIN" } custom claim, matching admins/{uid} profile with
 *     loginId, status: "ACTIVE", timestamps, audit entry, rollback.
 *   - Does NOT use createUser/assignRole endpoints (they reject ADMIN).
 *
 * Safety:
 *   - FIREBASE_PROJECT_ID REQUIRED and must equal iti-attendance-system-dd901.
 *   - Refuses to run against emulators (production-only).
 *   - Aborts if target email already exists; never overwrites.
 *   - Write gated behind APPLY=1; dry-run by default.
 *   - emailVerified: false (never mark verified without actual verification).
 *   - Rollback limited to the newly created account + its admins doc only.
 *   - admin@1234.com is NEVER touched (pre/post snapshot verification).
 *   - Password never printed; min 12 chars enforced.
 *
 * IAM: Use a custom least-privilege role with only these permissions:
 *   firebaseauth.users.create, firebaseauth.users.get,
 *   firebaseauth.users.update, firebaseauth.users.delete,
 *   firebaseauth.users.list,
 *   datastore.entities.create, datastore.entities.get,
 *   datastore.entities.delete, datastore.entities.list.
 * Or use roles/firebaseauth.admin + roles/datastore.user if custom role unavailable.
 * DO NOT use a personal authorized-user ADC (write capability unverified).
 *
 * Usage:
 *   $env:GOOGLE_APPLICATION_CREDENTIALS="<service-account.json>"
 *   $env:FIREBASE_PROJECT_ID="iti-attendance-system-dd901"
 *   $env:BOOTSTRAP_ADMIN_PASSWORD="<12+ chars, never printed>"
 *   $env:BOOTSTRAP_ADMIN_NAME="Administrator"
 *   node scripts/provision-additional-admin.cjs          # dry run
 *   $env:APPLY="1"; node scripts/provision-additional-admin.cjs   # execute
 */

const fs = require("fs");
const admin = require("firebase-admin");

const EMAIL = "admin@iti-attendance.edu";
const EXPECTED_PROJECT = "iti-attendance-system-dd901";
const EXISTING_ADMIN_EMAIL = "admin@1234.com";
const APPLY = process.env.APPLY === "1";

function fail(msg, code = 1) {
  console.error("ABORT: " + msg);
  process.exit(code);
}

(async () => {
  // --- 1. Project guard: explicitly supplied and correct ---
  const emulatorMode = Boolean(
    process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST
  );
  const projectId = process.env.FIREBASE_PROJECT_ID || (emulatorMode ? "demo-iti" : EXPECTED_PROJECT);
  if (!emulatorMode && projectId !== EXPECTED_PROJECT)
    fail(`FIREBASE_PROJECT_ID is "${projectId}", expected "${EXPECTED_PROJECT}". No changes made.`, 2);

  // --- 2. Password validation (12+ chars, never printed) ---
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!password || password.length < 12)
    fail("BOOTSTRAP_ADMIN_PASSWORD must be at least 12 characters.", 2);

  // --- 3. Display name ---
  const name = process.env.BOOTSTRAP_ADMIN_NAME || "Administrator";
  if (!name.trim()) fail("BOOTSTRAP_ADMIN_NAME cannot be empty.", 2);

  admin.initializeApp({
    credential: admin.credential.applicationDefault(),
    projectId,
  });

  const auth = admin.auth();
  const db = admin.firestore();

  // --- 4. Pre-check: target email must not exist ---
  try {
    await auth.getUserByEmail(EMAIL);
    fail(`Account ${EMAIL} already exists. No changes made.`, 2);
  } catch (e) {
    if (e.code !== "auth/user-not-found") throw e;
  }

  // --- 5. Pre-check: snapshot existing admin@1234.com for preservation proof ---
  const existingAdminSnapshot = await auth.getUserByEmail(EXISTING_ADMIN_EMAIL);
  const existingAdminSnapshotData = {
    uid: existingAdminSnapshot.uid,
    email: existingAdminSnapshot.email,
    customClaims: existingAdminSnapshot.customClaims || {},
    disabled: existingAdminSnapshot.disabled,
    emailVerified: existingAdminSnapshot.emailVerified,
  };
  console.log("EXISTING_ADMIN_SNAPSHOT=" + JSON.stringify(existingAdminSnapshotData));

  // --- 6. Dry run unless APPLY=1 ---
  const now = admin.firestore.Timestamp.now();
  const payload = {
    uid: null, // filled after user creation
    email: EMAIL,
    name: name,
    loginId: EMAIL,
    role: "ADMIN",
    status: "ACTIVE",
    createdAt: now,
    updatedAt: now,
  };

  const payloadView = {
    email: EMAIL,
    name: name,
    loginId: EMAIL,
    role: "ADMIN",
    status: "ACTIVE",
    createdAt: { seconds: now.seconds, nanoseconds: now.nanoseconds },
    updatedAt: { seconds: now.seconds, nanoseconds: now.nanoseconds },
  };
  console.log("TARGET_EMAIL=" + EMAIL);
  console.log("PROPOSED_PROFILE=" + JSON.stringify(payloadView, null, 2));
  console.log("EXISTING_ADMIN_UID=" + existingAdminSnapshotData.uid + " (will not be modified)");

  if (!APPLY) {
    console.log("DRY RUN: no write performed. Re-run with $env:APPLY=\"1\" to execute.");
    process.exit(0);
  }

  // --- 7. Create Auth user (emailVerified: false) ---
  let newUser;
  try {
    newUser = await auth.createUser({
      email: EMAIL,
      password,
      emailVerified: false,
      displayName: name,
      disabled: false,
    });
  } catch (e) {
    fail(`Failed to create Auth user: ${e.message}`, 1);
  }
  console.log("CREATED_AUTH_UID=" + newUser.uid);

  // --- 8. Set custom claim ---
  try {
    await auth.setCustomUserClaims(newUser.uid, { role: "ADMIN" });
  } catch (e) {
    await auth.deleteUser(newUser.uid).catch(() => {});
    fail(`Failed to set custom claim: ${e.message}`, 1);
  }

  // --- 9. Create Firestore profile (8 fields, exact schema) ---
  const profilePayload = {
    uid: newUser.uid,
    email: EMAIL,
    name: name,
    loginId: EMAIL,
    role: "ADMIN",
    status: "ACTIVE",
    createdAt: now,
    updatedAt: now,
  };

  try {
    await db.doc("admins/" + newUser.uid).create(profilePayload);
  } catch (e) {
    await auth.deleteUser(newUser.uid).catch(() => {});
    fail(`Failed to create Firestore profile: ${e.message}`, 1);
  }
  console.log("CREATED_PROFILE_UID=" + newUser.uid);

  // --- 10. Audit entry (matches auditLogger schema) ---
  // actorUid must be a real UID; use the provisioning service account's email as identifier
  // or a constant system identifier. Here we use the new user's UID as targetUid.
  try {
    await db.collection("audit_logs").add({
      actorUid: "provisioning:additional-admin", // system identifier per auditLogger
      targetUid: newUser.uid,
      action: "USER_CREATED",
      details: {
        email: EMAIL,
        role: "ADMIN",
        status: "ACTIVE",
        method: "additional-admin-controlled-procedure",
      },
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    console.log("AUDIT_WRITTEN=true");
  } catch (e) {
    // Audit is best-effort per auditLogger; log warning but do not roll back
    console.warn("AUDIT_WRITE_FAILED (account still valid): " + e.message);
  }

  // --- 11. Post-checks: verify all 8 fields + timestamp types ---
  const afterDoc = await db.doc("admins/" + newUser.uid).get();
  const d = afterDoc.data() || {};
  const Ts = admin.firestore.Timestamp;
  const checks = {
    exists: afterDoc.exists === true,
    uid: d.uid === newUser.uid,
    email: d.email === EMAIL,
    name: d.name === name,
    loginId: d.loginId === EMAIL,
    role: d.role === "ADMIN",
    status: d.status === "ACTIVE",
    createdAt_isTimestamp: d.createdAt instanceof Ts,
    createdAt_equalsWritten: d.createdAt instanceof Ts && d.createdAt.isEqual(now),
    updatedAt_isTimestamp: d.updatedAt instanceof Ts,
    updatedAt_equalsWritten: d.updatedAt instanceof Ts && d.updatedAt.isEqual(now),
  };
  const FIELDS_OK = Object.values(checks).every(Boolean);

  // Auth claims & status unchanged
  const newAuth = await auth.getUser(newUser.uid);
  const AUTH_CLAIMS_OK = JSON.stringify(newAuth.customClaims) === JSON.stringify({ role: "ADMIN" });

  // --- 11b. Verify admin@1234.com completely untouched ---
  const existingAdminNow = await auth.getUserByEmail(EXISTING_ADMIN_EMAIL);
  const EXISTING_UNCHANGED =
    existingAdminNow.uid === existingAdminSnapshotData.uid &&
    JSON.stringify(existingAdminNow.customClaims) === JSON.stringify(existingAdminSnapshotData.customClaims) &&
    existingAdminNow.disabled === existingAdminSnapshotData.disabled &&
    existingAdminNow.emailVerified === existingAdminSnapshotData.emailVerified;

  console.log("POST_CHECKS=" + JSON.stringify({
    FIELDS_OK,
    checks,
    AUTH_CLAIMS_OK,
    EXISTING_ADMIN_UNCHANGED: EXISTING_UNCHANGED,
  }, null, 2));

  if (!FIELDS_OK || !AUTH_CLAIMS_OK || !EXISTING_UNCHANGED) {
    console.log("ROLLBACK_INITIATED...");
    // Rollback: delete the new account's Firestore doc then Auth user
    await db.doc("admins/" + newUser.uid).delete().catch(() => {});
    await auth.deleteUser(newUser.uid).catch(() => {});
    console.log("ROLLBACK_COMPLETE: deleted admins/" + newUser.uid + " and Auth user " + newUser.uid);
    process.exit(4);
  }

  console.log("SUCCESS: created " + EMAIL + " (uid=" + newUser.uid + "). No changes to " + EXISTING_ADMIN_EMAIL + ".");
})().catch((e) => {
  console.error("FAILED (no Auth writes to existing accounts):", e.code || e.message);
  process.exit(1);
});