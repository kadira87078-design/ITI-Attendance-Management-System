/**
 * Attendance input validation.
 */

export type AttendanceStatus = "PRESENT" | "ABSENT" | "LATE" | "HALF_DAY";

export const ATTENDANCE_STATUSES: AttendanceStatus[] = [
  "PRESENT",
  "ABSENT",
  "LATE",
  "HALF_DAY",
];

export interface AttendanceRecordInput {
  studentUid: string;
  date: string; // YYYY-MM-DD
  subjectId: string | null; // Daily model: subjects are not used (always null)
  status: AttendanceStatus;
  markedBy: string;
  classGroupId?: string;
  notes?: string;
}

export interface ValidationError {
  field: string;
  message: string;
}

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const UID_REGEX = /^[a-zA-Z0-9_-]{6,}$/;

/**
 * Validates and normalizes a single attendance record input.
 * Throws an Error listing all validation problems.
 */
export function validateAttendanceInput(input: unknown): AttendanceRecordInput {
  const errors: ValidationError[] = [];

  const record = input as Record<string, unknown>;

  if (!record.studentUid || typeof record.studentUid !== "string" || !UID_REGEX.test(record.studentUid)) {
    errors.push({ field: "studentUid", message: "A valid student UID is required." });
  }

  if (!record.date || typeof record.date !== "string" || !isValidDateString(record.date)) {
    errors.push({ field: "date", message: "Date must be a valid YYYY-MM-DD date." });
  }

  // Subjects are not part of the daily model: subjectId is optional and
  // ignored (normalized to null) for backwards compatibility.
  if (
    record.subjectId !== undefined &&
    record.subjectId !== null &&
    typeof record.subjectId !== "string"
  ) {
    errors.push({ field: "subjectId", message: "Subject ID must be a string." });
  }

  if (!record.status || !ATTENDANCE_STATUSES.includes(record.status as AttendanceStatus)) {
    errors.push({
      field: "status",
      message: `Status must be one of: ${ATTENDANCE_STATUSES.join(", ")}.`,
    });
  }

  if (!record.markedBy || typeof record.markedBy !== "string" || !UID_REGEX.test(record.markedBy)) {
    errors.push({ field: "markedBy", message: "A valid marker UID is required." });
  }

  if (record.notes !== undefined && typeof record.notes !== "string") {
    errors.push({ field: "notes", message: "Notes must be a string." });
  }

  if (errors.length > 0) {
    const message = errors.map((e) => `${e.field}: ${e.message}`).join("; ");
    throw new Error(`Invalid attendance record: ${message}`);
  }

  return {
    studentUid: record.studentUid as string,
    date: record.date as string,
    subjectId: null,
    status: record.status as AttendanceStatus,
    markedBy: record.markedBy as string,
    classGroupId: record.classGroupId ? String(record.classGroupId) : undefined,
    notes: record.notes ? String(record.notes) : undefined,
  };
}

/**
 * Validates a YYYY-MM-DD calendar date (rejects e.g. 2024-13-40).
 */
export function isValidDateString(value: string): boolean {
  if (!DATE_REGEX.test(value)) {
    return false;
  }
  const date = new Date(value);
  if (isNaN(date.getTime())) {
    return false;
  }
  return date.toISOString().slice(0, 10) === value;
}
