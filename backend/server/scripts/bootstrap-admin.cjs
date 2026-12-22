"use strict";
/**
 * One-time ADMIN bootstrap (operator role only).
 *
 * Creates the first ADMIN Auth user + custom claim + users/{uid} doc.
 * Supply values only via the operator shell environment:
 *
 *   $env:BOOTSTRAP_ADMIN_EMAIL = "admin@your-institute.example"
 *   $env:BOOTSTRAP_ADMIN_PASSWORD = "<strong unique password, 12+ chars>"
 *   $env:BOOTSTRAP_ADMIN_NAME = "Administrator"   (optional)
 *   node scripts/bootstrap-admin.cjs
 *
 * Production: run with FIREBASE_PROJECT_ID=iti-attendance-system-dd901 and
 * GOOGLE_APPLICATION_CREDENTIALS set (same guard as bootstrap-principal.cjs).
 * Emulator: set FIRESTORE_EMULATOR_HOST/FIREBASE_AUTH_EMULATOR_HOST first;
 * the project then defaults to demo-iti.
 *
 * Safety: refuses to run if any ADMIN exists in EITHER Firebase Auth or the
 * Firestore users collection (an Auth-only ADMIN such as admin@1234.com still
 * blocks a second bootstrap ADMIN), and refuses to overwrite an existing
 * account. The password is never printed. No account is publicly
 * self-registerable - ADMIN accounts are created only by this bootstrap for
 * the first ADMIN or by a separately approved controlled provisioning
 * procedure; assignRole/createUser reject ADMIN roles.
 *
 * Promote-existing mode (explicit, narrow):
 *   $env:BOOTSTRAP_ADMIN_PROMOTE_EXISTING = "1"
 *   $env:BOOTSTRAP_ADMIN_EMAIL = "admin@1234.com"   (the ONLY promotable email)
 *   node scripts/bootstrap-admin.cjs
 * Promotes an EXISTING Auth user (same UID, password untouched): merges the
 * ADMIN custom claim (preserving any other claims) and creates the
 * users/{uid} doc only if absent. Refuses any other email, stops without
 * changes when the account is missing or an ADMIN already exists, and
 * restores the prior claims if the Firestore write fails. No password env
 * var is required (or used) in this mode.
 */
const fs = require("fs");
const admin = require("firebase-admin");

// Enumerate Firebase Auth accounts carrying the ADMIN custom claim. The
// one-time guard must consider BOTH Auth and Firestore: an ADMIN that exists
// only in Auth (no users/{uid} document, e.g. the pre-existing admin@1234.com)
// must still block minting a second bootstrap ADMIN. Fails closed: if the
// Auth list cannot be read, the caller is aborted rather than risk a second
// privileged account.
async function listAuthAdmins(auth) {
  const admins = [];
  let pageToken;
  do {
    const page = await auth.listUsers(1000, pageToken);
    for (const u of page.users || []) {
      if (u.customClaims && u.customClaims.role === "ADMIN") admins.push(u);
    }
    pageToken = page.pageToken;
  } while (pageToken);
  return admins;
}

async function main() {
  const emulatorMode = Boolean(
    process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST,
  );
  const projectId =
    process.env.FIREBASE_PROJECT_ID || (emulatorMode ? "demo-iti" : "iti-attendance-system-dd901");
  if (!emulatorMode && projectId !== "iti-attendance-system-dd901") {
    throw new Error(
      `Refusing to run against unexpected project "${projectId}". ` +
        "Set FIREBASE_PROJECT_ID=iti-attendance-system-dd901 explicitly.",
    );
  }
  const email = String(process.env.BOOTSTRAP_ADMIN_EMAIL || "").trim().toLowerCase();
  const password = String(process.env.BOOTSTRAP_ADMIN_PASSWORD || "");
  const name = String(process.env.BOOTSTRAP_ADMIN_NAME || "Administrator").trim() || "Administrator";
  const promoteExisting = process.env.BOOTSTRAP_ADMIN_PROMOTE_EXISTING === "1";
  // Hard restriction: promote mode may only ever target this one account.
  const PROMOTE_ALLOWED_EMAIL = "admin@1234.com";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("BOOTSTRAP_ADMIN_EMAIL is missing or invalid.");
  }
  if (promoteExisting && email !== PROMOTE_ALLOWED_EMAIL) {
    throw new Error(
      `Refusing to promote ${email}: only ${PROMOTE_ALLOWED_EMAIL} may be promoted to ADMIN. No changes made.`,
    );
  }
  if (!promoteExisting && password.length < 12) {
    throw new Error("BOOTSTRAP_ADMIN_PASSWORD must be at least 12 characters.");
  }

  let app;
  if (emulatorMode) {
    app = admin.initializeApp({ projectId });
  } else {
    const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (!credentialsPath || !fs.existsSync(credentialsPath)) {
      throw new Error(
        "Firebase Admin credentials file not found" +
          (credentialsPath ? ` at "${credentialsPath}"` : " (GOOGLE_APPLICATION_CREDENTIALS is not set)") +
          ". Point it at the service-account JSON key from Firebase Console > Project settings > " +
          "Service accounts > Generate new private key. Never use the Firebase Web API key here.",
      );
    }
    app = admin.initializeApp({
      credential: admin.credential.applicationDefault(),
      projectId,
    });
  }
  const auth = app.auth();
  const db = app.firestore();

  // Refuse to mint a second bootstrap ADMIN: an existing ADMIN must use the
  // authenticated admin flows to create further administrators.
  const existingAdmins = await db.collection("users").where("role", "==", "ADMIN").limit(1).get();
  if (!existingAdmins.empty) {
    console.log("An ADMIN account already exists. No changes made; bootstrap is one-time only.");
    return;
  }

  if (promoteExisting) {
    let existingUser;
    try {
      existingUser = await auth.getUserByEmail(email);
    } catch (err) {
      if (err && err.code === "auth/user-not-found") {
        throw new Error(
          `No existing Auth account found for ${email}. Nothing was promoted or changed; create the account first, then re-run.`,
        );
      }
      throw err;
    }

    const existingProfile = await db.collection("users").doc(existingUser.uid).get();
    if (existingProfile.exists) {
      throw new Error(
        `A users profile already exists for ${email} (uid ${existingUser.uid}). ` +
          "Refusing to overwrite it; review that account manually. No changes made.",
      );
    }

    const priorClaims = existingUser.customClaims ? { ...existingUser.customClaims } : null;
    try {
      await auth.setCustomUserClaims(existingUser.uid, {
        ...(priorClaims || {}),
        role: "ADMIN",
      });
      const now = new Date();
      await db.collection("users").doc(existingUser.uid).create({
        uid: existingUser.uid,
        email,
        name: existingUser.displayName || name,
        loginId: email,
        role: "ADMIN",
        status: "ACTIVE",
        createdAt: now,
        updatedAt: now,
      });
    } catch (err) {
      await auth.setCustomUserClaims(existingUser.uid, priorClaims).catch(() => {});
      throw err;
    }
    console.log(`Admin promoted (existing account preserved): uid=${existingUser.uid} email=${email}`);
    return;
  }

  // Non-promote (create the first ADMIN): also enforce the one-time rule
  // against Firebase Auth, so an ADMIN that exists only in Auth (no
  // users/{uid} document) blocks a second bootstrap ADMIN.
  let authAdmins;
  try {
    authAdmins = await listAuthAdmins(auth);
  } catch (err) {
    throw new Error(
      "Could not enumerate Firebase Auth ADMIN accounts to enforce the one-time guard; aborting without changes. " +
        err.message,
    );
  }
  if (authAdmins.length > 0) {
    console.log(
      `An ADMIN account already exists in Firebase Auth (${authAdmins
        .map((u) => u.email || u.uid)
        .join(", ")}). No changes made; bootstrap creates only the first ADMIN.`,
    );
    return;
  }

  try {
    await auth.getUserByEmail(email);
    console.log(`Account already exists for ${email}. No changes made; review it manually.`);
    return;
  } catch (err) {
    if (!err || err.code !== "auth/user-not-found") throw err;
  }

  const user = await auth.createUser({
    email,
    password,
    emailVerified: true,
    displayName: name,
  });
  try {
    await auth.setCustomUserClaims(user.uid, { role: "ADMIN" });
    const now = new Date();
    await db.collection("users").doc(user.uid).create({
      uid: user.uid,
      email,
      name,
      loginId: email,
      role: "ADMIN",
      status: "ACTIVE",
      createdAt: now,
      updatedAt: now,
    });
  } catch (err) {
    await auth.deleteUser(user.uid).catch(() => {});
    throw err;
  }
  console.log(`Admin bootstrapped: uid=${user.uid} email=${email}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`BOOTSTRAP FAILED: ${err.message}`);
    process.exit(1);
  });
