"use strict";
const admin = require("firebase-admin");

async function main() {
  process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9099";
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
  
  const app = admin.initializeApp({
    projectId: "demo-iti",
  });
  const auth = admin.auth();
  const db = admin.firestore();
  
  const email = "teacher-test@iti.edu";
  const password = "TestPass123!";
  const name = "Test Teacher";
  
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
    displayName: "Test Teacher",
  });
  
  try {
    await auth.setCustomUserClaims(user.uid, { role: "TEACHER" });
    const now = new Date();
    await db.collection("users").doc(user.uid).create({
      uid: user.uid,
      email,
      name: "Test Teacher",
      role: "TEACHER",
      status: "ACTIVE",
      createdAt: now,
      updatedAt: now,
    });
    console.log(`Teacher bootstrapped: uid=${user.uid} email=${email}`);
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