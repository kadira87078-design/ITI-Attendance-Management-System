"use strict";
/**
 * Read-only Firestore backup export (Phase 3/4, Stage F).
 * Exports selected collections to a local JSON file for rollback.
 * Excludes secret-bearing collections (device_registrations,
 * device_sessions). Never prints credential contents.
 * Usage: node scripts/backup-export-readonly.cjs <outputPath>
 */
const fs = require("fs");
const admin = require("firebase-admin");

const SA_PATH =
  "C:/secrets/iti-attendance-system-dd901-firebase-adminsdk-fbsvc-f0c6b43dd3.json";
const COLLECTIONS = [
  "admins", "users", "principals", "Principals", "teachers", "Teachers",
  "students", "Students", "trades", "Trades", "batches", "attendance_records",
  "holidays", "Holidays", "login_id_registry", "audit_logs", "phone_index",
  "teacher_assignments", "holiday_requests", "student_addition_requests",
  "attendance_permission_requests",
];
const LIMIT = 5000;

function normalize(value) {
  if (value && typeof value.toDate === "function") return value.toDate().toISOString();
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") {
    if (typeof value._seconds === "number") return new Date(value._seconds * 1000).toISOString();
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = normalize(v);
    return out;
  }
  return value;
}

async function main() {
  const outPath = process.argv[2];
  if (!outPath) throw new Error("Usage: node backup-export-readonly.cjs <outputPath>");
  admin.initializeApp({
    credential: admin.credential.cert(SA_PATH),
    projectId: "iti-attendance-system-dd901",
  });
  const db = admin.firestore();
  const backup = {
    projectId: "iti-attendance-system-dd901",
    exportedAt: new Date().toISOString(),
    excludedCollections: ["device_registrations", "device_sessions"],
    collections: {},
  };
  for (const name of COLLECTIONS) {
    const snap = await db.collection(name).limit(LIMIT).get();
    backup.collections[name] = snap.docs.map((d) => ({ id: d.id, data: normalize(d.data() || {}) }));
    console.log(`${name}: ${snap.size} docs exported`);
  }
  fs.mkdirSync(require("path").dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(backup, null, 2));
  console.log(`BACKUP_WRITTEN ${outPath}`);
}

main().then(() => process.exit(0)).catch((e) => { console.error("BACKUP_FAILED", e.code || e.message); process.exit(1); });
