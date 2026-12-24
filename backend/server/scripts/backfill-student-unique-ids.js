#!/usr/bin/env node
"use strict";

/**
 * One-time backfill of permanent 5-digit Student Unique IDs.
 *
 * DRY RUN BY DEFAULT. Apply only with APPLY=1 or --apply:
 *   node scripts/backfill-student-unique-ids.js
 *   APPLY=1 node scripts/backfill-student-unique-ids.js
 *
 * - Inspects canonical `Students` and legacy `students` records, de-duplicating
 *   by Firebase Auth UID (canonical wins) so one student never gets two IDs.
 * - Deterministic ordering: createdAt, then rollNumber, then uid.
 * - Skips students who already have a valid `studentUniqueId`, and never
 *   overwrites an existing valid ID.
 * - Allocates through the transactional authoritative helper
 *   (`allocateStudentUniqueId`) so concurrent runs cannot duplicate IDs.
 * - Safe to re-run (idempotent). Adds only the `studentUniqueId` field;
 *   never deletes or rewrites other student fields.
 */

const { adminDb } = require("../src/admin");
const {
  STUDENT_UNIQUE_ID_COLLECTION,
  STUDENT_UNIQUE_ID_COUNTER_COLLECTION,
  STUDENT_UNIQUE_ID_COUNTER_DOC,
  STUDENT_UNIQUE_ID_MAX,
  formatStudentUniqueId,
  isValidStudentUniqueId,
  allocateStudentUniqueId,
} = require("../src/studentUniqueId");

const apply = process.argv.includes("--apply") || process.env.APPLY === "1";

function createdAtValue(data) {
  const value = data && data.createdAt;
  if (!value) return 0;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function main() {
  const [canonicalSnap, legacySnap, registrySnap, counterSnap] = await Promise.all([
    adminDb.collection("Students").get(),
    adminDb.collection("students").get(),
    adminDb.collection(STUDENT_UNIQUE_ID_COLLECTION).get(),
    adminDb
      .collection(STUDENT_UNIQUE_ID_COUNTER_COLLECTION)
      .doc(STUDENT_UNIQUE_ID_COUNTER_DOC)
      .get(),
  ]);

  // Canonical first; legacy only for UIDs not present in canonical collection.
  const byUid = new Map();
  for (const [snap, isCanonical] of [
    [canonicalSnap, true],
    [legacySnap, false],
  ]) {
    for (const doc of snap.docs) {
      const data = doc.data() || {};
      const uid = String(data.uid || doc.id);
      if (byUid.has(uid) && !isCanonical) continue;
      byUid.set(uid, {
        uid,
        collection: isCanonical ? "Students" : "students",
        docId: doc.id,
        data,
      });
    }
  }

  const assignedByUid = new Map();
  const takenIds = new Set();
  for (const doc of registrySnap.docs) {
    const data = doc.data() || {};
    if (data.status === "RETIRED") {
      takenIds.add(doc.id);
    } else if (data.uid) {
      takenIds.add(doc.id);
      assignedByUid.set(String(data.uid), doc.id);
    }
  }

  const students = [...byUid.values()].sort((a, b) => {
    const byDate = createdAtValue(a.data) - createdAtValue(b.data);
    if (byDate !== 0) return byDate;
    const byRoll = String(a.data.rollNumber || "").localeCompare(
      String(b.data.rollNumber || ""),
    );
    if (byRoll !== 0) return byRoll;
    return a.uid.localeCompare(b.uid);
  });

  const needsId = [];
  for (const student of students) {
    const existing = student.data.studentUniqueId;
    if (isValidStudentUniqueId(existing)) {
      takenIds.add(existing);
      continue;
    }
    if (assignedByUid.has(student.uid)) {
      // Registry already owns an ID for this student; heal missing field only.
      continue;
    }
    needsId.push(student);
  }

  console.log(`Students discovered (deduplicated by UID): ${students.length}`);
  console.log(`Students needing a Student Unique ID: ${needsId.length}`);

  // Build proposed assignments without writing anything.
  const nextRaw = Number((counterSnap.data() || {}).nextValue);
  let candidate =
    Number.isInteger(nextRaw) && nextRaw >= 1 ? nextRaw : 1;
  const proposals = [];
  for (const student of needsId) {
    while (candidate <= STUDENT_UNIQUE_ID_MAX && takenIds.has(formatStudentUniqueId(candidate))) {
      candidate += 1;
    }
    if (candidate > STUDENT_UNIQUE_ID_MAX) {
      console.error("ERROR: Student Unique ID pool exhausted.");
      process.exitCode = 1;
      return;
    }
    const id = formatStudentUniqueId(candidate);
    takenIds.add(id);
    proposals.push({ student, id });
    candidate += 1;
  }

  console.log("Proposed assignments:");
  for (const { student, id } of proposals) {
    console.log(
      `  ${id} -> ${student.collection}/${student.docId} (uid=${student.uid}, roll=${student.data.rollNumber || ""}, name=${student.data.name || ""})`,
    );
  }

  if (!apply) {
    console.log("DRY RUN only. Re-run with APPLY=1 or --apply to write IDs.");
    return;
  }

  if (proposals.length === 0) {
    console.log("Nothing to apply.");
    return;
  }

  let applied = 0;
  for (const { student } of proposals) {
    const id = await allocateStudentUniqueId(adminDb, {
      uid: student.uid,
      studentDocId: student.docId,
    });
    await adminDb
      .collection(student.collection)
      .doc(student.docId)
      .update({ studentUniqueId: id });
    applied += 1;
  }
  console.log(`Applied Student Unique IDs to ${applied} student(s).`);
}

module.exports = { main };

if (require.main === module) {
  main().catch((err) => {
    console.error("Backfill failed:", err && err.message ? err.message : err);
    process.exit(1);
  });
}
