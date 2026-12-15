/**
 * RFID event ingestion Cloud Function.
 *
 * IoT devices submit RFID scan events (deviceId, cardUid, timestamp). The
 * function authenticates the device, validates the student card, and records
 * the event as an attendance record (PRESENT) for the scanned date when the
 * student is active.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { logAudit, AuditAction } from "../utils/auditLogger";
import {
  attendanceDocId,
  hasDuplicateAttendance,
  studentSnapshotFields,
} from "../attendance/preventDuplicates";

export interface ReceiveRfidEventRequest {
  deviceId: string;
  sessionToken: string;
  cardUid: string;
  timestamp?: string; // ISO 8601; defaults to now
}

export interface ReceiveRfidEventResponse {
  accepted: boolean;
  studentUid?: string;
  name?: string;
  attendanceRecordId?: string;
  duplicate: boolean;
}

// NOTE: Session tokens issued by authenticateDevice are kept in memory of the
// calling device and validated here against a lightweight in-memory store for
// Phase 1. Production should use Firebase App Check or signed JWTs.
const activeSessionTokens = new Set<string>();

export function registerSessionToken(token: string): void {
  activeSessionTokens.add(token);
}

export function isValidSessionToken(token: string): boolean {
  return activeSessionTokens.has(token);
}

export const receiveRfidEvent = onCall<ReceiveRfidEventRequest>(
  async (request): Promise<ReceiveRfidEventResponse> => {
    // ------------------------------------------------------------------
    // 1. Validate input.
    // ------------------------------------------------------------------
    const { deviceId, sessionToken, cardUid, timestamp } = request.data;

    if (!deviceId || typeof deviceId !== "string") {
      throw new HttpsError("invalid-argument", "Device ID is required.");
    }
    if (!sessionToken || typeof sessionToken !== "string") {
      throw new HttpsError("invalid-argument", "Session token is required.");
    }
    if (!isValidSessionToken(sessionToken)) {
      throw new HttpsError("unauthenticated", "Invalid or expired device session token.");
    }
    if (!cardUid || typeof cardUid !== "string" || cardUid.trim().length === 0) {
      throw new HttpsError("invalid-argument", "Card UID is required.");
    }

    const eventDate = timestamp
      ? new Date(timestamp).toISOString().slice(0, 10)
      : new Date().toISOString().slice(0, 10);

    // ------------------------------------------------------------------
    // 2. Verify the device exists and is active.
    // ------------------------------------------------------------------
    const deviceDoc = await adminDb.collection("device_registrations").doc(deviceId).get();
    if (!deviceDoc.exists || !(deviceDoc.data() as { isActive?: boolean }).isActive) {
      await logAudit({
        actorUid: `device:${deviceId}`,
        action: AuditAction.RFID_EVENT_RECEIVED,
        details: { result: "DEVICE_INVALID", deviceId, cardUid: cardUid.trim() },
      });
      throw new HttpsError("permission-denied", "Device is not registered or active.");
    }

    // ------------------------------------------------------------------
    // 3. Validate the student card.
    // ------------------------------------------------------------------
    const studentsSnapshot = await adminDb
      .collection("users")
      .where("role", "==", "STUDENT")
      .where("cardId", "==", cardUid.trim())
      .limit(1)
      .get();

    if (studentsSnapshot.empty) {
      await logAudit({
        actorUid: `device:${deviceId}`,
        action: AuditAction.RFID_EVENT_RECEIVED,
        details: { result: "CARD_NOT_FOUND", deviceId, cardUid: cardUid.trim() },
      });
      return { accepted: false, duplicate: false };
    }

    const studentDoc = studentsSnapshot.docs[0];
    const student = studentDoc.data() as {
      name?: string;
      status?: string;
      classGroupId?: string | null;
    };

    if (student.status !== "ACTIVE") {
      await logAudit({
        actorUid: `device:${deviceId}`,
        targetUid: studentDoc.id,
        action: AuditAction.RFID_EVENT_RECEIVED,
        details: { result: "STUDENT_INACTIVE", deviceId, cardUid: cardUid.trim() },
      });
      return { accepted: false, duplicate: false };
    }

    // ------------------------------------------------------------------
    // 4. Prevent duplicate attendance for the day and record the event.
    // ------------------------------------------------------------------
    const duplicate = await hasDuplicateAttendance({
      studentUid: studentDoc.id,
      date: eventDate,
    });

    if (duplicate) {
      await logAudit({
        actorUid: `device:${deviceId}`,
        targetUid: studentDoc.id,
        action: AuditAction.RFID_EVENT_RECEIVED,
        details: { result: "DUPLICATE", deviceId, cardUid: cardUid.trim(), date: eventDate },
      });
      return { accepted: true, studentUid: studentDoc.id, name: student.name, duplicate: true };
    }

    const attendanceRef = adminDb
      .collection("attendance_records")
      .doc(attendanceDocId(studentDoc.id, eventDate));
    try {
      await attendanceRef.create({
        studentUid: studentDoc.id,
        ...studentSnapshotFields(student as { [key: string]: unknown }),
        date: eventDate,
        subjectId: null,
        status: "PRESENT",
        checkInTime: null,
        checkOutTime: null,
        markedBy: `device:${deviceId}`,
        source: "RFID",
        deviceId,
        classGroupId: student.classGroupId ?? null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    } catch (err) {
      const code = (err as { code?: unknown })?.code;
      if (code === 6 || code === "already-exists" || /already exists/i.test(String((err as Error)?.message || ""))) {
        await logAudit({
          actorUid: `device:${deviceId}`,
          targetUid: studentDoc.id,
          action: AuditAction.RFID_EVENT_RECEIVED,
          details: { result: "DUPLICATE", deviceId, cardUid: cardUid.trim(), date: eventDate },
        });
        return { accepted: true, studentUid: studentDoc.id, name: student.name, duplicate: true, attendanceRecordId: attendanceRef.id };
      }
      throw err;
    }

    await logAudit({
      actorUid: `device:${deviceId}`,
      targetUid: studentDoc.id,
      action: AuditAction.RFID_EVENT_RECEIVED,
      details: { result: "RECORDED", deviceId, cardUid: cardUid.trim(), date: eventDate },
    });

    return {
      accepted: true,
      studentUid: studentDoc.id,
      name: student.name,
      attendanceRecordId: attendanceRef.id,
      duplicate: false,
    };
  },
);
