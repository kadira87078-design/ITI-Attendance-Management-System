"use strict";
/**
 * One-time ADMIN bootstrap (operator role only).
 *
 * Creates the first ADMIN Auth user + custom claim + admins/{uid} doc +
 * login_id_registry/{ADMIN001@LMIT} entry (approved schema, Phase 8).
 * Supply values only via the operator shell environment:
 *
 *   $env:BOOTSTRAP_ADMIN_EMAIL = "admin@your-institute.example"
 *   $env:BOOTSTRAP_ADMIN_PASSWORD = "<strong unique password, 12+ chars>"
 *     (optional; when unset the approved initial password applies)
 *   $env:BOOTSTRAP_ADMIN_NAME = "Administrator"   (optional)
 *   node scripts/bootstrap-admin.cjs
 *
 * Production: run with FIREBASE_PROJECT_ID=iti-attendance-system-dd901 and
 * GOOGLE_APPLICATION_CREDENTIALS set (same guard as bootstrap-principal.cjs).
 * Emulator: set FIRESTORE_EMULATOR_HOST/FIREBASE_AUTH_EMULATOR_HOST first;
 * the project then defaults to demo-iti.
 *
 * Safety: refuses to run if any ADMIN user already exists, and refuses to
 * overwrite an existing account. The password is never printed. No account
 * is publicly self-registerable - ADMIN accounts are created only by this
 * bootstrap or by an existing ADMIN via createPrincipal-style endpoints.
 *
 * Promote-existing mode (explicit, narrow):
 *   $env:BOOTSTRAP_ADMIN_PROMOTE_EXISTING = "1"
 *   $env:BOOTSTRAP_ADMIN_EMAIL = "admin@1234.com"   (the ONLY promotable email)
 *   node scripts/bootstrap-admin.cjs
 * Promotes an EXISTING Auth user (same UID, password untouched): merges the
 * ADMIN custom claim (preserving any other claims) and creates the
 * admins/{uid} doc + registry entry only if absent. Refuses any other email, stops without
 * changes when the account is missing or an ADMIN already exists, and
 * restores the prior claims if the Firestore write fails. No password env
 * var is required (or used) in this mode.
 */
const fs = require("fs");
const admin = require("firebase-admin");

// Next sequential ADMIN Login ID (ADMIN001@LMIT, ADMIN002@LMIT, ...),
// allocated against login_id_registry so an issued ID is never reused.
async function nextAdminLoginId(db) {
  for (let n = 1; n <= 999; n += 1) {
    const candidate = `ADMIN${String(n).padStart(3, "0")}@LMIT`;
    const snap = await db.collection("login_id_registry").doc(candidate).get();
    if (!snap.exists) return candidate;
  }
  throw new Error("Could not allocate an ADMIN Login ID.");
}

// Approved Admin initial password (Phase 12B Task 2A). Firebase Auth
// requires at least 6 characters; "admin123" satisfies this. An operator
// may still override via BOOTSTRAP_ADMIN_PASSWORD (>= 12 characters kept
// as the stronger custom-password rule). The value is only ever passed to
// Auth createUser — never written to Firestore or printed.
const ADMIN_INITIAL_PASSWORD = "admin123";
function resolveBootstrapAdminPassword(env) {
  const supplied = String((env && env.BOOTSTRAP_ADMIN_PASSWORD) || "");
  if (supplied) {
    if (supplied.length < 12) {
      throw new Error("BOOTSTRAP_ADMIN_PASSWORD must be at least 12 characters.");
    }
    return supplied;
  }
  return ADMIN_INITIAL_PASSWORD;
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
  const password = resolveBootstrapAdminPassword(process.env);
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
  // resolveBootstrapAdminPassword enforces the custom-password rule
  // (>= 12) when BOOTSTRAP_ADMIN_PASSWORD is supplied and otherwise
  // applies the approved initial password.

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
  const existingAdmins = await db.collection("admins").limit(1).get();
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

    const existingProfile = await db.collection("admins").doc(existingUser.uid).get();
    if (existingProfile.exists) {
      throw new Error(
        `An admins profile already exists for ${email} (uid ${existingUser.uid}). ` +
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
      const adminLoginId = await nextAdminLoginId(db);
      const batch = db.batch();
      batch.create(db.collection("admins").doc(existingUser.uid), {
        name: existingUser.displayName || name,
        loginId: adminLoginId,
        email,
        phone: "",
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });
      batch.create(db.collection("login_id_registry").doc(adminLoginId), {
        role: "ADMIN",
        accountUid: existingUser.uid,
        createdAt: now,
      });
      await batch.commit();
    } catch (err) {
      await auth.setCustomUserClaims(existingUser.uid, priorClaims).catch(() => {});
      throw err;
    }
    console.log(`Admin promoted (existing account preserved): uid=${existingUser.uid} email=${email}`);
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
  let adminLoginId = null;
  try {
    await auth.setCustomUserClaims(user.uid, { role: "ADMIN" });
    const now = new Date();
    adminLoginId = await nextAdminLoginId(db);
    const batch = db.batch();
    batch.create(db.collection("admins").doc(user.uid), {
      name,
      loginId: adminLoginId,
      email,
      phone: "",
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
    batch.create(db.collection("login_id_registry").doc(adminLoginId), {
      role: "ADMIN",
      accountUid: user.uid,
      createdAt: now,
    });
    await batch.commit();
  } catch (err) {
    await auth.deleteUser(user.uid).catch(() => {});
    throw err;
  }
  console.log(`Admin bootstrapped: uid=${user.uid} loginId=${adminLoginId} email=${email}`);
}

module.exports = { ADMIN_INITIAL_PASSWORD, resolveBootstrapAdminPassword, nextAdminLoginId };

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(`BOOTSTRAP FAILED: ${err.message}`);
      process.exit(1);
    });
}
