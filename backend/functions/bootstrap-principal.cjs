// RETIRED (Phase 8): legacy divergent backend script. It writes the legacy
// `users` collection and must never run. Use
// backend/server/scripts/bootstrap-principal.cjs (approved schema) instead.
throw new Error(
  "RETIRED: backend/functions/bootstrap-principal.cjs is disabled. " +
  "Use backend/server/scripts/bootstrap-principal.cjs.",
);

const admin = require("firebase-admin");

async function main() {
  const email = "admin@test.com";
  const expectedUid = "QXY8tYR3Y8hFPAeFkRdjqMz7UQ62";

  const app = admin.initializeApp({
    credential: admin.credential.applicationDefault(),
    projectId: "iti-attendance-system-dd901",
  });

  const auth = app.auth();
  const db = app.firestore();

  const user = await auth.getUserByEmail(email);

  if (user.uid !== expectedUid) {
    throw new Error("UID mismatch. Stopping safely.");
  }

  if (user.disabled) {
    throw new Error("Account is disabled. Stopping safely.");
  }

  await auth.setCustomUserClaims(user.uid, {
    ...(user.customClaims || {}),
    role: "PRINCIPAL",
  });

  const now = admin.firestore.Timestamp.now();

  await db.collection("users").doc(user.uid).set({
    uid: user.uid,
    name: "Test Principal",
    email,
    role: "PRINCIPAL",
    status: "ACTIVE",
    updatedAt: now,
  }, { merge: true });

  console.log("SUCCESS: Existing admin@test.com is now PRINCIPAL.");
  console.log("UID:", user.uid);
}

main().catch((error) => {
  console.error("BOOTSTRAP FAILED:", error.message);
  process.exitCode = 1;
});
