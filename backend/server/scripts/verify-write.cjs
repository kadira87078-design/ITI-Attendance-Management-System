const admin = require("firebase-admin");

admin.initializeApp({
  credential: admin.credential.applicationDefault(),
  projectId: "iti-attendance-system-dd901",
});

const auth = admin.auth();
const db = admin.firestore();

(async () => {
  const TEST_EMAIL = "test-write-permission@iti-attendance.edu";
  const TEST_PASSWORD = "TestPass12345!";
  
  console.log("Testing Auth createUser...");
  try {
    const user = await auth.createUser({
      email: TEST_EMAIL,
      password: TEST_PASSWORD,
      emailVerified: false,
      displayName: "Test User",
      disabled: false,
    });
    console.log("✅ Auth createUser OK - UID:", user.uid);
    
    console.log("Testing setCustomUserClaims...");
    await auth.setCustomUserClaims(user.uid, { role: "ADMIN" });
    console.log("✅ setCustomUserClaims OK");
    
    console.log("Testing Firestore create...");
    const now = new Date();
    await db.doc("users/" + user.uid).create({
      uid: user.uid,
      email: TEST_EMAIL,
      name: "Test User",
      loginId: TEST_EMAIL,
      role: "ADMIN",
      status: "ACTIVE",
      createdAt: admin.firestore.Timestamp.now(),
      updatedAt: admin.firestore.Timestamp.now(),
    });
    console.log("✅ Firestore create OK");
    
    console.log("Testing audit_logs write...");
    await admin.firestore().collection("audit_logs").add({
      actorUid: "test:verify",
      targetUid: user.uid,
      action: "USER_CREATED",
      details: { email: TEST_EMAIL, role: "ADMIN", status: "ACTIVE" },
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    console.log("✅ audit_logs write OK");
    
    // Cleanup
    await db.doc("users/" + user.uid).delete();
    await auth.deleteUser(user.uid);
    console.log("✅ Cleanup complete");
    
  } catch (e) {
    console.log("❌ Error:", e.code, e.message);
    process.exit(1);
  }
  process.exit(0);
})().catch(e => {
  console.error("Error:", e.code, e.message);
  process.exit(1);
});