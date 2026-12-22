const admin = require("firebase-admin");

admin.initializeApp({
  credential: admin.credential.applicationDefault(),
});

console.log("Project ID:", admin.app().options.projectId);

const auth = admin.auth();
const db = admin.firestore();

(async () => {
  try {
    const u = await auth.getUserByEmail("admin@1234.com");
    console.log("Auth read OK - existing admin:", u.uid);
    const d = await db.doc("users/" + u.uid).get();
    console.log("Firestore read OK - doc exists:", d.exists);
  } catch (e) {
    console.log("Error:", e.code, e.message);
  }
  process.exit(0);
})().catch(e => {
  console.error("Error:", e.code, e.message);
  process.exit(1);
});