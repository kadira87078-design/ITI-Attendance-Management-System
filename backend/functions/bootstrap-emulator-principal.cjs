"use strict";
const admin = require("firebase-admin");

async function main() {
  // Set emulator environment
  process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9099";
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
  
  const app = admin.initializeApp({
    projectId: "demo-iti",
  });
  const auth = admin.auth();
  const db = admin.firestore();
  
  const email = "principal-test@iti.edu";
  const password = "TestPass123!";
  const name = "Test Principal";
  
  try {
    await auth.getUserByEmail(email);
    console.log(`Account already exists for ${email}.`);
    return;
  } catch (err) {
    if (!err || err.code !== "auth/user-not-found") throw err;
  }
  
  const user = await auth.createUser({
    email,
    password,
    emailVerified: true,
    displayName: "Test Principal",
  });
  
  try {
    await auth.setCustomUserClaims(user.uid, { role: "PRINCIPAL" });
    const now = new Date();
    await db.collection("users").doc(user.uid).create({
      uid: user.uid,
      email,
      name: "Test Principal",
      role: "PRINCIPAL",
      status: "ACTIVE",
      createdAt: now,
      updatedAt: now,
    });
    console.log(`Principal bootstrapped: uid=${user.uid} email=${email}`);
  } catch (err) {
    await auth.deleteUser(user.uid).catch(() => {});
    throw err;
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`BOOTSTRAP FAILED: ${err.message}`);
    process.exit(1);
  });