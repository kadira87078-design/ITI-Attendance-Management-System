// Pure helpers for turning raw attendance_records documents into display
// rows. This module intentionally imports nothing from Firebase so it can be
// unit-tested in plain Node (see frontend/tests/attendanceRecord.test.js).
//
// Stored schema (existing attendance_records collection, written by the
// manual/RFID backend paths and by the eSSL Excel sync):
//   studentUid: string, studentName?: string, date: "YYYY-MM-DD",
//   status: "PRESENT" | "ABSENT" | "LATE" | "HALF_DAY",
//   checkInTime: "HH:MM:SS" | null, checkOutTime: "HH:MM:SS" | null,
//   subjectId?: string | null, source?: string, ...
// A missing check-out is meaningful (e.g. single-punch day) and is displayed
// as an em dash; a value is never invented.

const pad2 = (n) => String(n).padStart(2, '0');

const recordDate = (record) => {
  if (typeof record.date === 'string') return record.date;
  if (record.date?.toDate) {
    // Firestore Timestamp-like value.
    const d = record.date.toDate();
    if (d instanceof Date && !Number.isNaN(d.getTime())) {
      return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    }
    return '';
  }
  if (record.date instanceof Date && !Number.isNaN(record.date.getTime())) {
    const d = record.date;
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }
  return '';
};

const dateFromDateValue = (d) =>
  `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;

/**
 * Normalizes any stored clock value to "HH:MM:SS", or null when absent or
 * unparseable. Accepts "HH:MM", "HH:MM:SS", ISO date-time strings, Date
 * objects and Firestore Timestamp-like objects ({ toDate() }).
 */
export const normalizeClockTime = (value) => {
  if (value == null) return null;

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : dateFromDateValue(value);
  }
  if (typeof value === 'object' && typeof value.toDate === 'function') {
    try {
      const d = value.toDate();
      return d instanceof Date && !Number.isNaN(d.getTime())
        ? dateFromDateValue(d)
        : null;
    } catch {
      return null;
    }
  }
  if (typeof value !== 'string') return null;

  const text = value.trim();
  if (!text) return null;

  const timeMatch = text.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!text.includes('T') && !/\d{4}-\d{2}-\d{2}/.test(text)) {
    // Plain clock text must be exactly the time (optionally with AM/PM in
    // legacy values): reject trailing junk instead of guessing.
    if (!/^\d{1,2}:\d{2}(:\d{2})?(\s?[aApP][mM])?$/.test(text)) return null;
  }
  if (!timeMatch) return null;

  let hours = Number(timeMatch[1]);
  const minutes = Number(timeMatch[2]);
  const seconds = timeMatch[3] ? Number(timeMatch[3]) : 0;
  if (minutes > 59 || seconds > 59) return null;

  const meridiem = text.match(/([aApP])[mM]\s*$/);
  if (meridiem) {
    if (hours < 1 || hours > 12) return null;
    const isPM = meridiem[1].toLowerCase() === 'p';
    hours = (hours % 12) + (isPM ? 12 : 0);
  } else if (hours > 23) {
    return null;
  }
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
};

/** Display label for a clock value: canonical time or an em dash. */
export const clockTimeLabel = (value) => normalizeClockTime(value) || '—';

/** Frontend display status for a backend attendance status. */
export const attendanceStatusLabel = (status) => {
  switch (String(status || '').toUpperCase()) {
    case 'PRESENT':
      return 'Present';
    case 'ABSENT':
      return 'Absent';
    case 'LATE':
      return 'Late';
    case 'HALF_DAY':
      return 'Half Day';
    default:
      return status || 'No record';
  }
};

/**
 * Maps one raw attendance document (or an already-normalized record) to the
 * shared display shape. Times come from checkInTime/checkOutTime when present
 * and fall back to inTime/outTime, so re-normalizing a mapped record is safe.
 */
export const normalizeAttendanceRecord = (record = {}) => {
  const backendStatus = record.status ?? record.backendStatus ?? '';
  const inTime = normalizeClockTime(record.checkInTime ?? record.inTime ?? null);
  const outTime = normalizeClockTime(record.checkOutTime ?? record.outTime ?? null);
  return {
    id: record.id || '',
    studentUid: record.studentUid || '',
    studentName: record.studentName || '',
    date: recordDate(record),
    status: attendanceStatusLabel(backendStatus),
    backendStatus,
    subjectId: record.subjectId || '',
    rollNumber: record.rollNumber || '',
    tradeId: record.tradeId || '',
    batchId:
      record.batchId !== undefined && record.batchId !== null
        ? record.batchId
        : record.classGroupId ?? null,
    inTime,
    outTime,
    inLabel: inTime || '—',
    outLabel: outTime || '—',
    source: record.source || '',
    markedBy: record.markedBy || '',
    classGroupId: record.classGroupId || null,
    notes: record.notes || ''
  };
};

const timeOf = (record, normalizedKey, rawKey) =>
  normalizeClockTime(record?.[normalizedKey] ?? record?.[rawKey] ?? null);

/**
 * Earliest check-in and latest check-out across one day's records (a student
 * may have one record per subject). Nulls are ignored; nothing is invented.
 */
export const summarizeDayTimes = (records = []) => {
  let inTime = null;
  let outTime = null;
  (records || []).forEach((record) => {
    const candidateIn = timeOf(record, 'inTime', 'checkInTime');
    const candidateOut = timeOf(record, 'outTime', 'checkOutTime');
    if (candidateIn && (!inTime || candidateIn < inTime)) inTime = candidateIn;
    if (candidateOut && (!outTime || candidateOut > outTime)) outTime = candidateOut;
  });
  return {
    inTime,
    outTime,
    inLabel: inTime || '—',
    outLabel: outTime || '—'
  };
};

/**
 * Display rows for one student: only records whose studentUid matches,
 * newest date first. The name falls back to the signed-in student's profile
 * name because manual/RFID records may not carry studentName.
 */
export const toStudentAttendanceRows = (records = [], options = {}) => {
  const { studentUid = '', fallbackName = '', limit } = options || {};
  const rows = (records || [])
    .map((record) => normalizeAttendanceRecord(record))
    .filter((record) => !studentUid || record.studentUid === studentUid)
    .map((record) => ({
      ...record,
      studentName: record.studentName || fallbackName || ''
    }))
    .sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      if (a.subjectId !== b.subjectId) return String(a.subjectId).localeCompare(String(b.subjectId));
      return String(a.id).localeCompare(String(b.id));
    });
  return Number.isFinite(limit) && limit > 0 ? rows.slice(0, limit) : rows;
};
