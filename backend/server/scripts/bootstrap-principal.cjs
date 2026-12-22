"use strict";
/**
 * One-time PRODUCTION Principal bootstrap (operator role only).
 *
 * Creates the first PRINCIPAL Auth user + custom claim + Principals/{uid}
 * doc + login_id_registry/{PRINCIPAL001@LMIT} entry (approved schema, Phase 8)
 * in the REAL project `iti-attendance-system-dd901`. Never commit the
 * values below; supply them only via the operator's shell environment:
 *
 *   $env:GOOGLE_APPLICATION_CREDENTIALS = "C:\\path\\to\\service-account.json"
 *   $env:FIREBASE_PROJECT_ID = "iti-attendance-system-dd901"
 *   $env:BOOTSTRAP_PRINCIPAL_EMAIL = "principal@your-institute.example"
 *   $env:BOOTSTRAP_PRINCIPAL_PASSWORD = "<strong unique password>"
 *   node scripts/bootstrap-principal.cjs
 *
 * Safety: refuses to overwrite an existing account. If the email already
 * exists it prints the UID and exits without changing anything — review
 * that account manually (Firebase console) instead of re-running.
 * The password is never printed.
 */
const fs = require("fs");
const admin = require("firebase-admin");

// Next sequential PRINCIPAL Login ID (PRINCIPAL001@LMIT, ...), allocated
// against login_id_registry so an issued ID is never reused.
async function nextPrincipalLoginId(db) {
  for (let n = 1; n <= 999; n += 1) {
    const candidate = `PRINCIPAL${String(n).padStart(3, "0")}@LMIT`;
    const snap = await db.collection("login_id_registry").doc(candidate).get();
    if (!snap.exists) return candidate;
  }
  throw new Error("Could not allocate a PRINCIPAL Login ID.");
}

async function main() {
  const projectId = process.env.FIREBASE_PROJECT_ID || "iti-attendance-system-dd901";
  if (projectId !== "iti-attendance-system-dd901") {
    throw new Error(
      `Refusing to run against unexpected project "${projectId}". ` +
        "Set FIREBASE_PROJECT_ID=iti-attendance-system-dd901 explicitly.",
    );
  }
  const email = String(process.env.BOOTSTRAP_PRINCIPAL_EMAIL || "").trim().toLowerCase();
  const password = String(process.env.BOOTSTRAP_PRINCIPAL_PASSWORD || "");
  const name = String(process.env.BOOTSTRAP_PRINCIPAL_NAME || "Principal").trim() || "Principal";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("BOOTSTRAP_PRINCIPAL_EMAIL is missing or invalid.");
  }
  if (password.length < 12) {
    throw new Error("BOOTSTRAP_PRINCIPAL_PASSWORD must be at least 12 characters.");
  }
  if (process.env.FIREBASE_AUTH_EMULATOR_HOST || process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error("Emulator env vars are set — refusing to run against a non-production target.");
  }
  const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!credentialsPath || !fs.existsSync(credentialsPath)) {
    throw new Error(
      "Firebase Admin credentials file not found" +
        (credentialsPath ? ` at "${credentialsPath}"` : " (GOOGLE_APPLICATION_CREDENTIALS is not set)") +
        ". Point it at the service-account JSON key from Firebase Console > Project settings > " +
        "Service accounts > Generate new private key. Never use the Firebase Web API key here.",
    );
  }

  const app = admin.initializeApp({
    credential: admin.credential.applicationDefault(),
    projectId,
  });
  const auth = app.auth();
  const db = app.firestore();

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
  let principalLoginId = null;
  try {
    await auth.setCustomUserClaims(user.uid, { role: "PRINCIPAL" });
    const now = new Date();
    principalLoginId = await nextPrincipalLoginId(db);
    const batch = db.batch();
    batch.create(db.collection("Principals").doc(user.uid), {
      name,
      loginId: principalLoginId,
      email,
      phone: String(process.env.BOOTSTRAP_PRINCIPAL_PHONE || "").trim(),
      isActive: true,
      mustChangePassword: true,
      createdAt: now,
      updatedAt: now,
    });
    batch.create(db.collection("login_id_registry").doc(principalLoginId), {
      role: "PRINCIPAL",
      accountUid: user.uid,
      createdAt: now,
    });
    await batch.commit();
  } catch (err) {
    await auth.deleteUser(user.uid).catch(() => {});
    throw err;
  }
  console.log(`Principal bootstrapped: uid=${user.uid} loginId=${principalLoginId} email=${email}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`BOOTSTRAP FAILED: ${err.message}`);
    process.exit(1);
  });
