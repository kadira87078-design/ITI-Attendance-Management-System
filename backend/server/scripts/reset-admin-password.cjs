const admin = require("firebase-admin");

admin.initializeApp({
  credential: admin.credential.applicationDefault(),
  projectId: "iti-attendance-system-dd901",
});

const UID = "T23gEp8ex5UT8wHvYEbmpdcRzYe2";

(async () => {
  try {
    console.log("=== Secure Password Reset for admin@iti-attendance.edu ===\n");
    
    // Read new password from environment variable (never logged)
    const newPassword = process.env.NEW_ADMIN_PASSWORD;
    if (!newPassword) {
      console.error("ERROR: NEW_ADMIN_PASSWORD environment variable not set.");
      process.exit(1);
    }
    if (newPassword.length < 12) {
      console.error("ERROR: Password must be at least 12 characters.");
      process.exit(1);
    }
    
    console.log("Target UID: T23gEp8ex5UT8wHvYEbmpdcRzYe2");
    console.log("Updating password...");
    
    await admin.auth().updateUser("T23gEp8ex5UT8wHvYEbmpdcRzYe2", {
      password: newPassword,
    });
    console.log("✅ Password updated successfully.");
    
    // Verify user still exists and is valid
    const updatedUser = await admin.auth().getUser("T23gEp8ex5UT8wHvYEbmpdcRzYe2");
    console.log("✅ User verified after password update.");
    console.log("UID:", updatedUser.uid);
    console.log("Password hash updated:", !!updatedUser.passwordHash);
    
    console.log("\n=== Password reset complete ===");
    console.log("New password set securely (never logged).");
    console.log("You can now test login at: https://iti-attendance-system-dd901.web.app/login");
    
  } catch (e) {
    console.error("ERROR:", e.code, e.message);
    process.exit(1);
  }
})().catch(e => {
  console.error("Fatal error:", e.message);
  process.exit(1);
});