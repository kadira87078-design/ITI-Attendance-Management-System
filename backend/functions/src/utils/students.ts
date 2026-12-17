/**
 * Student identity helpers (mirror of backend/server/src/handlers.js).
 *
 * Student document IDs are studentKey = studentname_rollnumber, assigned
 * at creation and immutable thereafter; the Firebase Auth UID lives in
 * the document's `uid` field (users/{uid} is unchanged). Legacy students
 * keyed by Auth UID remain resolvable by either identifier.
 */

import { adminDb } from "./admin";

export function studentKeyFromNameRoll(name: unknown, rollNumber: unknown): string | null {
  const slug = String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const roll = String(rollNumber ?? "").trim().toUpperCase();
  return slug && roll ? `${slug}_${roll}` : null;
}

export async function resolveStudentDoc(identifier: string) {
  if (!identifier || typeof identifier !== "string" || identifier.trim().length === 0) {
    return null;
  }
  const id = identifier.trim();
  const direct = await adminDb.collection("students").doc(id).get();
  if (direct.exists) return direct;
  const studentsCol = adminDb.collection("students");
  if (typeof studentsCol.where !== "function") return null;
  const byUid = await studentsCol.where("uid", "==", id).limit(1).get();
  if (!byUid.empty) return byUid.docs[0];
  return null;
}

export async function resolveStudentRef(identifier: string) {
  const resolved = await resolveStudentDoc(identifier);
  const docId = resolved ? resolved.id : String(identifier || "").trim();
  return adminDb.collection("students").doc(docId);
}

export function studentAuthUidFromDoc(
  studentDoc: FirebaseFirestore.DocumentSnapshot | null,
  fallback: string,
): string {
  const data = (studentDoc && typeof studentDoc.data === "function" && studentDoc.data()) || {};
  return (data as { uid?: string }).uid || (studentDoc && studentDoc.id) || fallback || "";
}

/** 24h "HH:MM[:SS]" -> 12-hour display "hh:mm AM/PM"; null stays null. */
export function formatDisplayTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = value.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const hour12 = hh % 12 === 0 ? 12 : hh % 12;
  const suffix = hh < 12 ? "AM" : "PM";
  return `${String(hour12).padStart(2, "0")}:${m[2]} ${suffix}`;
}

/**
 * Mirrors a successful attendance write into the lean daily structure
 * students/{studentDocId}/attendance/{date} holding only inTime/outTime.
 */
export async function mirrorDailyAttendance(
  studentDocId: string,
  date: string,
  inTime: unknown,
  outTime: unknown,
): Promise<void> {
  await adminDb
    .collection("students")
    .doc(studentDocId)
    .collection("attendance")
    .doc(date)
    .set({ inTime: formatDisplayTime(inTime), outTime: formatDisplayTime(outTime) });
}
