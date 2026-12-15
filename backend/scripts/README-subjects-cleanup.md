# Optional later cleanup: legacy subject data

The Subjects feature has been removed from the web app and the Cloud Functions
backend. Nothing in the application reads or writes `subjects/{subjectId}`
documents any more, and the `subjects` Firestore rules block and collection-group
index have been removed. **This cleanup is optional and has not been run.**

Existing Firestore data is intentionally left untouched so no historical
attendance is lost. You can leave it as-is indefinitely, or remove the legacy
`subjects` collection later with a one-off Admin SDK script after taking a
backup.

## What may still exist in an existing project

- `subjects/{subjectId}` documents (old subject catalog).
- `attendance_records` documents that were written with an old `subjectId`
  value. These are still readable and still accepted as legacy data; new
  attendance writes default a missing/empty `subjectId` to `"DAILY"`.

Do not remove `subjectId` from existing `attendance_records` documents: it is
still part of the duplicate key (student + date + subjectId) and is read by the
attendance and report code paths.

## Optional one-off cleanup (run yourself, with caution)

1. Back up Firestore first (for example `gcloud firestore export` or a full
   project backup).
2. Run a script from a trusted machine with `GOOGLE_APPLICATION_CREDENTIALS`
   pointing at a service account that has permission to delete documents in
   this project. The Admin SDK is already installed in `backend/functions`.
3. Verify the project ID before deleting anything. Deleting data is
   irreversible.

Example script (save outside the repository, for example
`C:\temp\cleanup-subjects.js`, and run with
`node C:\temp\cleanup-subjects.js` from `backend/functions`):

```js
const { initializeApp, applicationDefault } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID; // set explicitly
if (!PROJECT_ID) {
  throw new Error("Set FIREBASE_PROJECT_ID before running this script.");
}

initializeApp({ credential: applicationDefault(), projectId: PROJECT_ID });
const db = getFirestore();

async function deleteCollection(collectionPath) {
  let deleted = 0;
  for (;;) {
    const snap = await db.collection(collectionPath).limit(450).get();
    if (snap.empty) break;
    const batch = db.batch();
    snap.docs.forEach((doc) => batch.delete(doc.ref));
    await batch.commit();
    deleted += snap.size;
  }
  return deleted;
}

(async () => {
  const count = await deleteCollection("subjects");
  console.log(`Deleted ${count} document(s) from subjects.`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
```

The `subjects` collection is the only collection that belongs exclusively to
the removed feature. Do not drop or rewrite `attendance_records` as part of
this cleanup unless you have separately decided how to migrate historical
attendance keys.
