import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminAuth, adminDb } from "../utils/admin";
import { getCallerUser, requireTeacherOrAbove } from "../utils/authz";
import { hasPermission } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";
import { validateMachineAttendanceInput } from "../attendance/validateMachineAttendance";
import { DEFAULT_SUBJECT_ID } from "../attendance/validateAttendance";
import { findDuplicateAttendance } from "../attendance/preventDuplicates";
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

    // Look up the student by cardId in the users collection.
    const studentsSnapshot = await adminDb.collection("users").where("role", "==", "STUDENT").where("cardId", "==", cardUid.trim()).limit(1).get();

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
      checkInTime: new Date(eventDate + "T08:00:00").toLocaleTimeString("en-GB", { hour12: false }),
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

    // Prevent duplicate attendance.
    const dupResult = await findDuplicateAttendance({
      studentUid: validated.studentUid,
      date: validated.date,
      subjectId: validated.subjectId || DEFAULT_SUBJECT_ID,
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

    // Write the attendance record.
    const attendanceRef = adminDb.collection("attendance_records").doc();
    await attendanceRef.set({
      studentUid: validated.studentUid,
      date: validated.date,
      subjectId: validated.subjectId || DEFAULT_SUBJECT_ID,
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
        subjectId: validated.subjectId || DEFAULT_SUBJECT_ID,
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