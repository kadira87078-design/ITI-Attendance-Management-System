import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { createHash } from "crypto";
import { adminDb } from "../utils/admin";
import { mirrorDailyAttendance } from "../utils/students";
import { logAudit, AuditAction } from "../utils/auditLogger";
import { validateMachineAttendanceInput } from "../attendance/validateMachineAttendance";
import {
  attendanceDocId,
  findDuplicateAttendance,
  studentSnapshotFields,
} from "../attendance/preventDuplicates";
import type { AttendanceMachineRecordInput } from "../attendance/validateMachineAttendance";
import type { DuplicateMatch } from "../attendance/preventDuplicates";

export interface MachineAttendanceRequest {
  deviceId: string;
  sessionToken: string;
  cardUid: string;
  timestamp?: string;
  subjectId?: string;
  notes?: string;
}

export interface MachineAttendanceResponse {
  accepted: boolean;
  studentUid?: string;
  name?: string;
  attendanceRecordId?: string;
  duplicate: boolean;
  status: string;
}

export const processMachineAttendance = onCall(
  async (request): Promise<MachineAttendanceResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const { deviceId, sessionToken, cardUid, subjectId, notes } = request.data;

    // Verify the device is active and the token is valid.
    const deviceDoc = await adminDb.collection("device_registrations").doc(deviceId.trim()).get();

    if (!deviceDoc.exists || !(deviceDoc.data() as { isActive?: boolean }).isActive) {
      await logAudit({
        actorUid: `device:${deviceId}`,
        action: AuditAction.RFID_EVENT_RECEIVED,
        details: { result: "DEVICE_INVALID", deviceId, cardUid: cardUid.trim() },
      });
      throw new HttpsError(
        "permission-denied",
        "Device is not registered or active.",
      );
    }

    // Verify the device session token (hashed lookup, mirroring the server
    // backend's getValidDeviceSession): the session must exist, be bound
    // to this device, and be unexpired.
    const sessionId = createHash("sha256").update(String(sessionToken || "")).digest("hex");
    const sessionDoc = await adminDb.collection("device_sessions").doc(sessionId).get();
    const sessionData = sessionDoc.exists ? sessionDoc.data() : null;
    const expiresRaw = (sessionData as { expiresAt?: unknown } | null)?.expiresAt;
    const expiresMs = expiresRaw instanceof Date
      ? expiresRaw.getTime()
      : typeof (expiresRaw as { toDate?: unknown } | null)?.toDate === "function"
        ? ((expiresRaw as { toDate: () => Date }).toDate()).getTime()
        : new Date(expiresRaw as string).getTime();
    if (
      !sessionData ||
      (sessionData as { deviceId?: string }).deviceId !== deviceId.trim() ||
      !Number.isFinite(expiresMs) ||
      expiresMs <= Date.now()
    ) {
      await logAudit({
        actorUid: `device:${deviceId}`,
        action: AuditAction.RFID_EVENT_RECEIVED,
        details: { result: "DEVICE_INVALID", deviceId, cardUid: cardUid.trim() },
      });
      throw new HttpsError(
        "permission-denied",
        "Invalid or expired device session token.",
      );
    }

    // Look up the student by cardId in the students collection.
    const studentsSnapshot = await adminDb
      .collection("students")
      .where("cardId", "==", cardUid.trim())
      .limit(1)
      .get();

    if (studentsSnapshot.empty) {
      await logAudit({
        actorUid: `device:${deviceId}`,
        action: AuditAction.RFID_EVENT_RECEIVED,
        details: { result: "CARD_NOT_FOUND", deviceId, cardUid: cardUid.trim() },
      });
      return { accepted: false, duplicate: false, status: "CARD_NOT_FOUND" };
    }

    const studentDoc = studentsSnapshot.docs[0];
    const student = studentDoc.data();
    const studentUid = studentDoc.id;

    // Check student status is ACTIVE
    if (student.status !== "ACTIVE") {
      await logAudit({
        actorUid: `device:${deviceId}`,
        targetUid: studentUid,
        action: AuditAction.RFID_EVENT_RECEIVED,
        details: { result: "STUDENT_INACTIVE", deviceId, cardUid: cardUid.trim() },
      });
      return { accepted: false, duplicate: false, studentUid, name: student.name || "", status: "STUDENT_INACTIVE" };
    }

    // Build the attendance record input.
    const eventDate = request.data.timestamp ? new Date(request.data.timestamp).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);

    const rawInput = {
      studentUid,
      date: eventDate,
      subjectId: subjectId || undefined,
      status: "PRESENT",
      markedBy: `device:${deviceId}`,
      // Use the actual scan timestamp when supplied; never invent a time.
      checkInTime: request.data.timestamp
        ? new Date(request.data.timestamp).toLocaleTimeString("en-GB", { hour12: false })
        : null,
      checkOutTime: null,
      source: "MACHINE",
      classGroupId: student.classGroupId ?? undefined,
      notes: notes || undefined,
    };

    let validated: AttendanceMachineRecordInput;
    try {
      validated = validateMachineAttendanceInput(rawInput);
    } catch (err) {
      await logAudit({
        actorUid: `device:${deviceId}`,
        action: AuditAction.RFID_EVENT_RECEIVED,
        details: { result: "VALIDATION_ERROR", deviceId, cardUid: cardUid.trim(), error: String(err) },
      });
      throw new HttpsError("invalid-argument", "Failed to validate machine attendance record.", err instanceof Error ? err : new Error(String(err)));
    }

    // Prevent duplicate attendance (one record per student per day).
    const dupResult = await findDuplicateAttendance({
      studentUid: validated.studentUid,
      date: validated.date,
    });

    let duplicateMatch: DuplicateMatch | null = null;
    if (dupResult) {
      duplicateMatch = dupResult;
    }

    if (duplicateMatch) {
      await logAudit({
        actorUid: `device:${deviceId}`,
        targetUid: validated.studentUid,
        action: AuditAction.RFID_EVENT_RECEIVED,
        details: { result: "DUPLICATE", deviceId, cardUid: cardUid.trim(), date: validated.date },
      });
      return {
        accepted: true,
        studentUid: validated.studentUid,
        name: student.name || "",
        attendanceRecordId: duplicateMatch.recordId,
        duplicate: true,
        status: duplicateMatch.data.status || "PRESENT",
      };
    }

    // Write the daily attendance record (deterministic id; create() is the
    // atomic duplicate guard for concurrent submissions).
    const attendanceRef = adminDb
      .collection("attendance_records")
      .doc(attendanceDocId(validated.studentUid, validated.date));
    try {
      await attendanceRef.create({
        studentUid: validated.studentUid,
        ...studentSnapshotFields(student as { [key: string]: unknown }),
        date: validated.date,
        subjectId: null,
        status: validated.status,
        markedBy: validated.markedBy,
        classGroupId: validated.classGroupId,
        notes: validated.notes,
        source: "MACHINE",
        checkInTime: validated.checkInTime,
        checkOutTime: validated.checkOutTime,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      try {
        await mirrorDailyAttendance(
          validated.studentUid,
          validated.date,
          validated.checkInTime,
          validated.checkOutTime,
        );
      } catch (mirrorErr) {
        console.error("Failed to mirror lean daily attendance record.", mirrorErr);
      }
    } catch (err) {
      const code = (err as { code?: unknown })?.code;
      if (code === 6 || code === "already-exists" || /already exists/i.test(String((err as Error)?.message || ""))) {
        await logAudit({
          actorUid: `device:${deviceId}`,
          targetUid: validated.studentUid,
          action: AuditAction.RFID_EVENT_RECEIVED,
          details: { result: "DUPLICATE", deviceId, cardUid: cardUid.trim(), date: validated.date },
        });
        return {
          accepted: true,
          studentUid: validated.studentUid,
          name: student.name || "",
          attendanceRecordId: attendanceRef.id,
          duplicate: true,
          status: validated.status,
        };
      }
      throw err;
    }

    // Audit log.
    await logAudit({
      actorUid: `device:${deviceId}`,
      targetUid: validated.studentUid,
      action: AuditAction.RFID_EVENT_RECEIVED,
      details: {
        result: "RECORDED",
        deviceId,
        cardUid: cardUid.trim(),
        studentUid: validated.studentUid,
        date: validated.date,
        status: validated.status,
        subjectId: validated.subjectId || undefined,
      },
    });

    return {
      accepted: true,
      studentUid: validated.studentUid,
      name: student.name || "",
      attendanceRecordId: attendanceRef.id,
      duplicate: false,
      status: validated.status,
    };
  }
);