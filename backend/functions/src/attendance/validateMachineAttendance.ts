/***
 * Machine Attendance Record Input - Extended with machine source fields.
 *
 * This extends the base AttendanceRecordInput from validateAttendance.ts.
 * Machine attendance adds source, check-in/out timestamps, and HALF_DAY status.
 */

import { DEFAULT_SUBJECT_ID } from "./validateAttendance";

// Machine-attendance–specific statuses.
export type AttendanceMachineStatus = "PRESENT" | "ABSENT" | "LATE" | "HALF_DAY";

/** Machine attendance record input, validated by validateMachineAttendanceInput. */
export interface AttendanceMachineRecordInput {
  studentUid: string;
  date: string; // YYYY-MM-DD
  subjectId?: string | null; // Optional: defaults to DEFAULT_SUBJECT_ID
  status: AttendanceMachineStatus;
  markedBy: string; // UID of the machine/device or principal/teacher
  checkInTime?: string | null; // HH:MM or ISO time; may be null
  checkOutTime?: string | null; // HH:MM or ISO time; may be null
  source: "MACHINE" | "PRINCIPAL" | "TEACHER";
  classGroupId?: string | null; // Optional: batch/trade class group
  notes?: string | null;
}

/** Validates an extended machine attendance record input. */
export function validateMachineAttendanceInput(
  input: unknown
): AttendanceMachineRecordInput {
  const errors: Array<{ field: string; message: string }> = [];

  const record = input as Record<string, unknown> | undefined;

  if (!record) {
    errors.push({ field: "input", message: "Input record is required." });
  }

  // studentUid
  if (
    !record ||
    !record.studentUid ||
    typeof record.studentUid !== "string" ||
    !/^[a-zA-Z0-9_-]{6,}$/.test(record.studentUid)
  ) {
    errors.push({
      field: "studentUid",
      message: "A valid student UID is required.",
    });
  }

  // date
  if (
    !record ||
    !record.date ||
    typeof record.date !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(record.date)
  ) {
    errors.push({ field: "date", message: "Date must be a valid YYYY-MM-DD date." });
  }

  // status
  const validMachineStatuses: string[] = [
    "PRESENT",
    "ABSENT",
    "LATE",
    "HALF_DAY",
  ];
  if (
    !record ||
    !record.status ||
    !validMachineStatuses.includes(String(record.status))
  ) {
    errors.push({
      field: "status",
      message:
        "Status must be one of: PRESENT, ABSENT, LATE, HALF_DAY.",
    });
  }

  // markedBy
  if (
    !record ||
    !record.markedBy ||
    typeof record.markedBy !== "string" ||
    !/^[a-zA-Z0-9_-]{6,}$/.test(record.markedBy)
  ) {
    errors.push({
      field: "markedBy",
      message: "A valid marker UID is required.",
    });
  }

  // source
  if (
    !record ||
    !record.source ||
    !["MACHINE", "PRINCIPAL", "TEACHER"].includes(String(record.source))
  ) {
    errors.push({
      field: "source",
      message: "Source must be one of: MACHINE, PRINCIPAL, TEACHER.",
    });
  }

  // checkInTime: required for MACHINE source; optional format HH:MM or ISO
  if (
    record &&
    record.source === "MACHINE" &&
    !record.checkInTime &&
    String(record.status) !== "ABSENT"
  ) {
    errors.push({
      field: "checkInTime",
      message: "Check-in time is required for MACHINE source records.",
    });
  }

  // checkOutTime: optional; if provided, must be valid format
  if (record && record.checkOutTime) {
    // Accept HH:MM or ISO-ish
    const checkOutOk =
      /^([01]\d|2[0-3]):([0-5]\d)$/.test(String(record.checkOutTime)) ||
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/i.test(
        String(record.checkOutTime)
      );
    if (!checkOutOk) {
      errors.push({
        field: "checkOutTime",
        message:
          "Check-out time must be in HH:MM format or ISO 8601 format.",
      });
    }
  }

  // For HALF_DAY status, checkInTime is strongly recommended (not required
  // for PRINCIPAL-sourced records, but we flag missing checkInTime for
  // MACHINE/TEACHER sources).
  if (
    record &&
    String(record.status) === "HALF_DAY" &&
    !record.checkInTime &&
    !["PRINCIPAL"].includes(String(record.source))
  ) {
    errors.push({
      field: "checkInTime",
      message: "Check-in time is recommended for HALF_DAY status.",
    });
  }

  // notes
  if (record && record.notes !== undefined && typeof record.notes !== "string") {
    errors.push({ field: "notes", message: "Notes must be a string." });
  }

  if (errors.length > 0) {
    const message = errors.map((e) => `${e.field}: ${e.message}`).join("; ");
    throw new Error(`Invalid machine attendance record: ${message}`);
  }

  // Return a normalized record; fill missing optional fields with defaults.
  return {
    studentUid: String(record?.studentUid || ""),
    date: String(record?.date || new Date().toISOString().slice(0, 10)),
    subjectId:
      record?.subjectId !== undefined && record?.subjectId !== null && record?.subjectId !== ""
        ? String(record.subjectId)
        : DEFAULT_SUBJECT_ID,
    status: String(record?.status || "PRESENT") as AttendanceMachineStatus,
    markedBy: String(record?.markedBy || ""),
    checkInTime:
      record?.checkInTime !== undefined ? String(record.checkInTime) : null,
    checkOutTime:
      record?.checkOutTime !== undefined ? String(record.checkOutTime) : null,
    source: String(record?.source || "MACHINE") as
      | "MACHINE"
      | "PRINCIPAL"
      | "TEACHER",
    classGroupId:
      record?.classGroupId !== undefined ? String(record.classGroupId) : null,
    notes: record?.notes !== undefined ? String(record.notes) : null,
  };
}