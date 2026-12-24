"use strict";

// Permanent Student Unique ID allocation.
// IDs are sequential numeric strings starting from 1 (e.g. "1", "2", "3").
// Allocation happens inside a Firestore Admin SDK transaction so concurrent
// student creations can never receive the same ID.
// Retired IDs are marked and never reused.

const { HttpError } = require("./authz");

const STUDENT_UNIQUE_ID_COLLECTION = "student_unique_ids";
const STUDENT_UNIQUE_ID_COUNTER_COLLECTION = "counters";
const STUDENT_UNIQUE_ID_COUNTER_DOC = "studentUniqueId";

/**
 * Returns the ID as-is (numeric string, no padding).
 * Kept for backward compatibility; new code should use the raw value.
 */
function formatStudentUniqueId(value) {
  return String(value);
}

/**
 * Validates a Student Unique ID is a non-empty numeric string.
 * Accepts "1", "123", "00001", etc. Rejects empty, non-numeric, etc.
 */
function isValidStudentUniqueId(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    /^\d+$/.test(value)
  );
}

/**
 * Allocate the next permanent Student Unique ID.
 * IDs are sequential numeric strings starting from "1".
 * Allocation happens inside a Firestore Admin SDK transaction so concurrent
 * student creations can never receive the same ID.
 * Retired IDs are never reused.
 *
 * Returns the allocated ID as a numeric string (e.g. "1", "2", "3").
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
    let nextRaw = Number(counterData.nextValue);
    // Start at 1 if no previous counter or invalid value.
    if (!Number.isInteger(nextRaw) || nextRaw < 1) nextRaw = 1;

    // The candidate ID is the next number in the sequence.
    const candidateId = nextRaw.toString();
    // Check whether the candidate ID is already taken (assigned or retired).
    const taken = await tx.get(registry.doc(candidateId));
    if (taken.exists) {
      // Candidate is already in the registry. Scan forward until we find
      // an unused number. This guards against any prior retired IDs or
      // manual registry entries that occupy a number we expected to be free.
      let scan = Number(nextRaw) + 1;
      while (true) {
        const scanId = scan.toString();
        const scanTaken = await tx.get(registry.doc(scanId));
        if (!scanTaken.exists) {
          // Use this ID and advance the counter past it.
          nextRaw = scan;
          break;
        }
        // Safety: prevent infinite loop.
        if (scan > 1000000) {
          throw new HttpError(
            "failed-precondition",
            "Student Unique ID pool unexpectedly exhausted.",
          );
        }
        scan += 1;
      }
    } else {
      // Candidate is free; the counter advances past it for the next allocation.
      nextRaw = Number(nextRaw) + 1;
    }

    // Write the registry document for the new ID.
    tx.set(registry.doc(candidateId), {
      uid: String(uid),
      studentDocId: String(studentDocId),
      createdAt: new Date(),
      status: "ASSIGNED",
    });

    // Bump the counter so the next allocation starts after this ID.
    tx.set(
      counterRef,
      { nextValue: nextRaw, updatedAt: new Date() },
      { merge: true },
    );

    return candidateId;
  });
}

/**
 * Add a retirement tombstone to a deletion batch so a deleted student's ID
 * is never reallocated. Never deletes the registry document.
 *
 * If the ID is not a valid numeric string, this function is a no-op.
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
  formatStudentUniqueId,
  isValidStudentUniqueId,
  allocateStudentUniqueId,
  addStudentUniqueIdRetirement,
};