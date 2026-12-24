"use strict";

// Permanent 5-digit Student Unique ID allocation.
//
// Firestore is authoritative. IDs live in `student_unique_ids/{uniqueId}`
// with a counter at `counters/studentUniqueId`. Allocation happens inside a
// Firestore Admin SDK transaction so concurrent student creations can never
// receive the same ID. Retired IDs are never reused.

const { HttpError } = require("./authz");

const STUDENT_UNIQUE_ID_COLLECTION = "student_unique_ids";
const STUDENT_UNIQUE_ID_COUNTER_COLLECTION = "counters";
const STUDENT_UNIQUE_ID_COUNTER_DOC = "studentUniqueId";
const STUDENT_UNIQUE_ID_MIN = 1;
const STUDENT_UNIQUE_ID_MAX = 99999;
const STUDENT_UNIQUE_ID_REGEX = /^[0-9]{5}$/;

function formatStudentUniqueId(value) {
  return String(value).padStart(5, "0");
}

function isValidStudentUniqueId(value) {
  return (
    typeof value === "string" &&
    STUDENT_UNIQUE_ID_REGEX.test(value) &&
    value !== "00000"
  );
}

/**
 * Allocate the next available permanent 5-digit Student Unique ID.
 * Returns a zero-padded 5-character string (e.g. "00001").
 */
async function allocateStudentUniqueId(db, { uid, studentDocId }) {
  if (!uid || !studentDocId) {
    throw new HttpError(
      "invalid-argument",
      "Student UID and document ID are required to allocate a unique ID.",
    );
  }
  const counterRef = db
    .collection(STUDENT_UNIQUE_ID_COUNTER_COLLECTION)
    .doc(STUDENT_UNIQUE_ID_COUNTER_DOC);
  const registry = db.collection(STUDENT_UNIQUE_ID_COLLECTION);

  return db.runTransaction(async (tx) => {
    const counterSnap = await tx.get(counterRef);
    const counterData = counterSnap.data() || {};
    const nextRaw = Number(counterData.nextValue);
    let candidate =
      Number.isInteger(nextRaw) && nextRaw >= STUDENT_UNIQUE_ID_MIN
        ? nextRaw
        : STUDENT_UNIQUE_ID_MIN;

    while (candidate <= STUDENT_UNIQUE_ID_MAX) {
      const id = formatStudentUniqueId(candidate);
      const taken = await tx.get(registry.doc(id));
      if (!taken.exists) {
        // The shared counter document is both read and written inside this
        // transaction, so Firestore serializes concurrent allocations (and
        // retries conflicts). The existence check above guarantees no ID is
        // ever overwritten, including retired tombstones.
        tx.set(registry.doc(id), {
          uid: String(uid),
          studentDocId: String(studentDocId),
          createdAt: new Date(),
          status: "ASSIGNED",
        });
        tx.set(
          counterRef,
          { nextValue: candidate + 1, updatedAt: new Date() },
          { merge: true },
        );
        return id;
      }
      candidate += 1;
    }
    throw new HttpError(
      "failed-precondition",
      "Student Unique ID pool exhausted (99,999 IDs already assigned).",
    );
  });
}

/**
 * Add a retirement tombstone to a deletion batch so a deleted student's ID
 * is never reallocated. Never deletes the registry document.
 */
function addStudentUniqueIdRetirement(batch, db, { uniqueId, uid, studentDocId }) {
  if (!isValidStudentUniqueId(uniqueId)) return;
  batch.set(
    db.collection(STUDENT_UNIQUE_ID_COLLECTION).doc(uniqueId),
    {
      uid: String(uid || ""),
      studentDocId: String(studentDocId || ""),
      status: "RETIRED",
      retiredAt: new Date(),
    },
    { merge: true },
  );
}

module.exports = {
  STUDENT_UNIQUE_ID_COLLECTION,
  STUDENT_UNIQUE_ID_COUNTER_COLLECTION,
  STUDENT_UNIQUE_ID_COUNTER_DOC,
  STUDENT_UNIQUE_ID_MIN,
  STUDENT_UNIQUE_ID_MAX,
  formatStudentUniqueId,
  isValidStudentUniqueId,
  allocateStudentUniqueId,
  addStudentUniqueIdRetirement,
};
