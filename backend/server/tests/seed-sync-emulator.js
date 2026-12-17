"use strict";

/**
 * Seeds the local Firestore emulator with dummy students, a sync device and one
 * manually marked attendance record. Used by the Phase 1 end-to-end test only.
 *
 * It refuses to run unless FIRESTORE_EMULATOR_HOST is set, so it can never
 * touch production Firestore.
 *
 * Usage (PowerShell):
 *   $env:FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080"
 *   $env:FIREBASE_PROJECT_ID = "demo-iti"
 *   $env:ITI_SYNC_DEVICE_ID = "essl-pc-demo"
 *   $env:ITI_SYNC_KEY = "<generated key>"
 *   node tests/seed-sync-emulator.js
 */

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  console.error("Refusing to run: FIRESTORE_EMULATOR_HOST is not set.");
  process.exit(1);
}

process.env.FIREBASE_PROJECT_ID =
  process.env.FIREBASE_PROJECT_ID || "demo-iti";

const { adminDb } = require("../src/admin");
const { sha256Hex } = require("../src/attendanceSync");

const DEVICE_ID = (process.env.ITI_SYNC_DEVICE_ID || "").trim() || "essl-pc-demo";
const SYNC_KEY =
  typeof process.env.ITI_SYNC_KEY === "string"
    ? process.env.ITI_SYNC_KEY.trim()
    : process.env.ITI_SYNC_KEY;

const STUDENTS = [
  {
    uid: "demoStuA0001",
    name: "Aarav Sharma",
    rollNumber: "ITI2024001",
    deviceUserId: "ESSL-1001",
    tradeId: "RACS",
    batchId: "BATCH-1",
    classGroupId: "BATCH-1",
    status: "ACTIVE",
  },
  {
    uid: "demoStuB0002",
    name: "Diya Patel",
    rollNumber: "ITI2024002",
    deviceUserId: "ESSL-1002",
    tradeId: "FITS",
    batchId: "BATCH-2",
    classGroupId: "BATCH-2",
    status: "ACTIVE",
  },
  {
    uid: "demoStuC0003",
    name: "Kabir Singh",
    rollNumber: "ITI2024003",
    deviceUserId: null,
    tradeId: "RACS",
    batchId: "BATCH-1",
    classGroupId: "BATCH-1",
    status: "ACTIVE",
  },
  {
    uid: "demoStuInactive4",
    name: "Inactive Student",
    rollNumber: "ITI2099004",
    deviceUserId: "ESSL-9999",
    classGroupId: "BATCH-2",
    status: "INACTIVE",
  },
];

// Student document IDs are studentKey = studentname_rollnumber (see
// studentKeyFromNameRoll in src/handlers.js); the Auth UID stays in the
// document's `uid` field.
function studentKeyOf(student) {
  const slug = String(student.name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const roll = String(student.rollNumber || "").trim().toUpperCase();
  return slug && roll ? `${slug}_${roll}` : student.uid;
}

const DEMO_STUDENT_A_KEY = studentKeyOf(STUDENTS[0]);

async function clearAttendance(studentKeyValue, legacyUid) {
  const batch = adminDb.batch();
  const seen = new Set();
  for (const key of [studentKeyValue, legacyUid]) {
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const snapshot = await adminDb
      .collection("attendance_records")
      .where("studentUid", "==", key)
      .get();
    snapshot.docs.forEach((doc) => batch.delete(doc.ref));
  }
  const dailySnap = await adminDb
    .collection("students")
    .doc(studentKeyValue)
    .collection("attendance")
    .get();
  dailySnap.docs.forEach((doc) => batch.delete(doc.ref));
  await batch.commit();
}

async function main() {
  if (!SYNC_KEY || typeof SYNC_KEY !== "string") {
    console.error("ITI_SYNC_KEY is required.");
    process.exit(1);
  }

  await adminDb
    .collection("device_registrations")
    .doc(DEVICE_ID)
    .set({
      name: "College Attendance PC (emulator)",
      isActive: true,
      purpose: "EXCEL_SYNC",
      deviceKeyHash: sha256Hex(SYNC_KEY),
    });

  for (const student of STUDENTS) {
    const key = studentKeyOf(student);
    await adminDb
      .collection("students")
      .doc(key)
      .set({ ...student, studentKey: key });
    await clearAttendance(key, student.uid);
  }

  // Pre-existing manual attendance: the sample workbook has a row for this
  // student/date, which must be reported as a conflict and left untouched.
  await adminDb
    .collection("attendance_records")
    .doc(`${DEMO_STUDENT_A_KEY}_2026-12-02_GENERAL`)
    .set({
      studentUid: DEMO_STUDENT_A_KEY,
      date: "2026-12-02",
      subjectId: null,
      status: "LATE",
      markedBy: "teacher-demo-uid",
      notes: "Manual record created before the Excel sync (must be preserved).",
      createdAt: new Date(),
      updatedAt: new Date(),
    });

  // Lean daily copy of the manual record (status-only mark: both times null).
  await adminDb
    .collection("students")
    .doc(DEMO_STUDENT_A_KEY)
    .collection("attendance")
    .doc("2026-12-02")
    .set({ inTime: null, outTime: null });

  console.log(
    `Seeded ${STUDENTS.length} students, sync device "${DEVICE_ID}" and 1 manual record.`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Seeding failed:", err);
    process.exit(1);
  });
