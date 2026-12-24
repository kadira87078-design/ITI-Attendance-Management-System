import {
  collection,
  getDocs,
  onSnapshot,
  query,
  where
} from 'firebase/firestore';
import { db } from '../firebase/client';
import { getSessionRole, getSessionUid } from '../firebase/session';
import { normalizeAttendanceRecord, summarizeDayTimes } from './attendanceRecord';
import {
  addDays,
  monthKey,
  todayKey
} from '../utils/dateUtils';
import {
  STATUS_PRIORITY,
  applicableHolidaysFor,
  attendancePercent,
  elapsedMonthDays,
  isOffDayFor,
  presentDayEquivalent
} from '../utils/attendanceMath';
import { callFunction, fromAttendanceStatus, normalizeError } from './api';
import { studentService } from './studentService';

// Manual holiday entries are `{date, scope, tradeIds}` objects (or legacy
// date strings). TRADE holidays apply only to students of the listed trade;
// GLOBAL holidays apply to everyone.
export const isExtraHoliday = (key, extraHolidays = [], tradeId = '') =>
  applicableHolidaysFor(extraHolidays, tradeId).some((h) =>
    typeof h === 'string' ? h === key : h.date === key
  );

// Sundays, bank holidays, manual college holidays and 1st/3rd Saturdays
// are all off days, via the shared classifyDayOff priority rules. Callers
// pass the merged manual+bank list (HolidayContext.allHolidays) preserving
// scope/tradeIds; TRADE holidays only apply to students of that trade.
export const isOffDay = (key, extraHolidays = [], bankHolidays = [], tradeId = '') =>
  isOffDayFor(key, extraHolidays, bankHolidays, tradeId);

const aggregateRecords = (records) => {
  if (!records.length) return null;
  return records.reduce((best, record) => {
    const mapped = fromAttendanceStatus(record.status);
    if (!best || (STATUS_PRIORITY[mapped] || 0) > (STATUS_PRIORITY[best] || 0)) {
      return mapped;
    }
    return best;
  }, null);
};

// Mapping/display normalization (including checkIn/checkOut times) lives in
// attendanceRecord.js so it stays unit-testable without Firebase.
const mapRecord = (record) => normalizeAttendanceRecord(record);

const fetchStudentRecords = async (studentDocId, legacyUid) => {
  const byDate = new Map();
  let legacyError = null;
  const legacyKeys = [studentDocId, legacyUid].filter(
    (k, i, a) => k && a.indexOf(k) === i
  );
  // Backend history (Admin) returns correctly keyed legacy records with
  // lean times overlaid. Direct legacy queries cannot be used by a
  // student caller for studentKey-keyed records (rules compare the
  // stored studentUid field to the Auth UID), so prefer the API and
  // fall back to direct queries only when it is unavailable.
  try {
    const history = await callFunction('getStudentAttendanceHistory', {
      studentUid: studentDocId
    });
    (history.records || []).forEach((raw) => {
      const rec = mapRecord(raw);
      rec.studentUid = studentDocId;
      if (!byDate.has(rec.date)) byDate.set(rec.date, rec);
    });
  } catch (err) {
    legacyError = err;
  }
  for (const key of byDate.size === 0 ? legacyKeys : []) {
    try {
      const snapshot = await getDocs(
        query(collection(db, 'attendance_records'), where('studentId', '==', key))
      );
      snapshot.docs.forEach((docSnap) => {
        const rec = mapRecord({ id: docSnap.id, ...docSnap.data() });
        rec.studentUid = studentDocId;
        if (!byDate.has(rec.date)) byDate.set(rec.date, rec);
      });
    } catch (err) {
      legacyError = err;
    }
  }
  if (byDate.size === 0 && legacyError) {
    throw normalizeError(legacyError, 'Could not load attendance records.');
  }
  return Array.from(byDate.values());
};

const fetchStudentDateRecords = async (studentDocId, dateKey, legacyUid) => {
  const byDate = new Map();
  let legacyError = null;
  const legacyKeys = [studentDocId, legacyUid].filter(
    (k, i, a) => k && a.indexOf(k) === i
  );
  // See fetchStudentRecords: prefer the backend history API for the
  // legacy base (correct keying + status), direct queries as fallback.
  try {
    const history = await callFunction('getStudentAttendanceHistory', {
      studentUid: studentDocId
    });
    (history.records || [])
      .filter((raw) => raw.date === dateKey)
      .forEach((raw) => {
        const rec = mapRecord(raw);
        rec.studentUid = studentDocId;
        if (!byDate.has(rec.date)) byDate.set(rec.date, rec);
      });
  } catch (err) {
    legacyError = err;
  }
  for (const key of byDate.size === 0 ? legacyKeys : []) {
    try {
      const snapshot = await getDocs(
        query(
          collection(db, 'attendance_records'),
          where('studentId', '==', key),
          where('date', '==', dateKey)
        )
      );
      snapshot.docs.forEach((docSnap) => {
        const rec = mapRecord({ id: docSnap.id, ...docSnap.data() });
        rec.studentUid = studentDocId;
        if (!byDate.has(rec.date)) byDate.set(rec.date, rec);
      });
    } catch (err) {
      legacyError = err;
    }
  }
  if (byDate.size === 0 && legacyError) {
    throw normalizeError(legacyError, 'Could not load attendance for this date.');
  }
  return Array.from(byDate.values());
};

const fetchDateRecords = async (dateKey) => {
  // Date-wide attendance comes from the scoped backend report endpoint
  // for every role: teachers cannot run date-wide direct queries under
  // the list rules, and the endpoint overlays lean
  // students/{id}/attendance/{date} times onto legacy records.
  try {
    const data = await callFunction('getAttendanceReportData', { from: dateKey, to: dateKey });
    return (data.records || []).map((record) => mapRecord(record));
  } catch (err) {
    throw normalizeError(err, 'Could not load attendance for this date.');
  }
};

const fetchRangeRecords = async (start, end) => {
  // Same list-rules limitation as fetchDateRecords: the backend endpoint
  // is role-scoped and capped at 62 days per request, so larger ranges
  // are fetched in sequential windows and merged.
  try {
    const out = [];
    let cursor = start;
    while (cursor <= end) {
      const windowEnd = addDays(cursor, 61);
      const to = windowEnd < end ? windowEnd : end;
      const data = await callFunction('getAttendanceReportData', { from: cursor, to });
      out.push(...(data.records || []).map((record) => mapRecord(record)));
      cursor = addDays(to, 1);
    }
    return out;
  } catch (err) {
    throw normalizeError(err, 'Could not load attendance records for this period.');
  }
};

  const rowFor = (student, dateKey, status, dayRecords = []) => {
    const times = summarizeDayTimes(dayRecords);
    return {
      ...student,
      date: dateKey,
      status: status || 'No record',
      inTime: times.inTime,
      outTime: times.outTime,
      inLabel: times.inLabel,
      outLabel: times.outLabel
    };
  };

const groupByStudent = (records) => {
  const byStudent = new Map();
  records.forEach((record) => {
    if (!byStudent.has(record.studentUid)) byStudent.set(record.studentUid, []);
    byStudent.get(record.studentUid).push(record);
  });
  return byStudent;
};

export const attendanceService = {
  /**
   * Mark daily attendance via the trusted backend (`processAttendance`).
   * The backend enforces ADMIN/TEACHER scope, duplicate prevention and
   * stamps `markedBy` from the verified caller — never from client data.
   * `records`: [{ studentUid|uid, status: 'PRESENT'|'ABSENT'|'LATE'|'HALF_DAY' }]
   * Returns { processed, skipped } from the backend.
   */
  async markAttendance(dateKey, records = []) {
    const payload = (records || [])
      .map((r) => ({
        studentUid: r.studentUid || r.uid,
        date: dateKey,
        status: String(r.status || '').toUpperCase()
      }))
      .filter((r) => r.studentUid && r.status);
    if (!payload.length) {
      const err = new Error('Select at least one student to mark attendance.');
      err.code = 'invalid-argument';
      throw err;
    }
    try {
      return await callFunction('processAttendance', { records: payload });
    } catch (err) {
      throw normalizeError(err, 'Could not save attendance.');
    }
  },

  /** Raw records for one student (rules allow owner, principal and teacher). */
  async getStudentRecords(studentUid) {
    return fetchStudentRecords(studentUid);
  },

  /**
   * Realtime subscription to one student's attendance_records documents.
   * Firestore rules only allow a student to read their own records, so the
   * requested uid must be the signed-in user's uid; anything else is
   * rejected locally before subscribing. Returns the unsubscribe function.
   * This is the ONLY attendance listener in the app: callers must not add
   * polling or a second listener for the same student.
   */
  subscribeToStudentRecords(studentDocId, onData, onError, authUid) {
    const sessionUid = getSessionUid();
    const expectedAuthUid = authUid || sessionUid;
    let unsubscribe = () => {};
    let stopped = false;
    const fail = (err) => {
      if (onError) onError(normalizeError(err, 'Could not subscribe to attendance records.'));
    };
    (async () => {
      try {
        let verified = false;
        if (studentDocId && sessionUid) {
          if (studentDocId === sessionUid) {
            verified = true; // legacy students keyed by Auth UID
          } else if (expectedAuthUid) {
            // Verify via the backend getStudent API (direct students
            // list queries fail rules evaluation for `list`); it only
            // returns the caller's own record to a STUDENT caller.
            const me = await studentService.getStudentById(expectedAuthUid);
            verified = !!me && me.id === studentDocId;
          }
        }
        if (!verified) {
          const err = new Error('You can only subscribe to your own attendance records.');
          err.code = 'permission-denied';
          fail(err);
          return;
        }
        const legacyByDate = new Map();
        try {
          const legacy = await fetchStudentRecords(
            studentDocId,
            expectedAuthUid !== studentDocId ? expectedAuthUid : undefined
          );
          legacy.forEach((r) => legacyByDate.set(r.date, r));
        } catch {
          // Lean subscription below still applies.
        }
        unsubscribe = onSnapshot(
          query(collection(db, 'attendance_records'), where('studentId', '==', expectedAuthUid || studentDocId)),
          (snapshot) => {
            const merged = new Map(legacyByDate);
            snapshot.docs.forEach((docSnap) => {
              const rec = mapRecord({ id: docSnap.id, ...docSnap.data() });
              merged.set(rec.date, rec);
            });
            // Drop stale dates no longer present in the live query only when snapshot is non-empty handled by caller merge semantics.
            if (onData) onData(Array.from(merged.values()));
          },
          (err) => fail(err)
        );
        if (stopped) unsubscribe();
      } catch (err) {
        fail(err);
      }
    })();
    return () => {
      stopped = true;
      unsubscribe();
    };
  },

  /** Raw records for a date range, or the signed-in student's own records. */
  async getRangeRecords(start, end) {
    const role = await getSessionRole();
    const uid = getSessionUid();
    if (!uid) return [];

    if (role === 'student') {
      const me = await studentService.getStudentById(uid);
      const own = await fetchStudentRecords(me.id, uid);
      return own.filter((record) => record.date >= start && record.date <= end);
    }
    return fetchRangeRecords(start, end);
  },

  async getAttendanceForDate(key, extraHolidays = []) {
    const role = await getSessionRole();
    const uid = getSessionUid();
    if (!uid) return [];

    if (role === 'student') {
      let student;
      try {
        student = await studentService.getStudentById(uid);
      } catch {
        return [];
      }
      const records = await fetchStudentDateRecords(student.id, key, uid);
      const off = isOffDay(key, extraHolidays, [], student.tradeId || '');
      const status = off ? 'Holiday' : aggregateRecords(records);
      return [rowFor(student, key, status, records)];
    }

    const [students, records] = await Promise.all([
      studentService.getStudents(),
      fetchDateRecords(key)
    ]);

    const byStudent = groupByStudent(records);

    return students.map((student) => {
      const dayRecords =
        (student.id ? byStudent.get(student.id) : undefined) ||
        byStudent.get(student.uid) ||
        [];
      const off = isOffDay(key, extraHolidays, [], student.tradeId || '');
      const status = off ? 'Holiday' : aggregateRecords(dayRecords);
      return rowFor(student, key, status, dayRecords);
    });
  },

  async getStudentDay(student, key, extraHolidays = []) {
    const records = await fetchStudentDateRecords(student.id, key, student.uid);
    const off = isOffDay(key, extraHolidays, [], student.tradeId || '');
    const status = off ? 'Holiday' : aggregateRecords(records);
    const times = summarizeDayTimes(records);
    return {
      studentId: student.id,
      roll: student.rollNumber,
      studentName: student.name || records[0]?.studentName || '',
      date: key,
      status: status || 'No record',
      inTime: times.inTime,
      outTime: times.outTime,
      inLabel: times.inLabel,
      outLabel: times.outLabel,
      recorded: records.length > 0
    };
  },

  async getStudentMonth(student, monthRefKey, extraHolidays = []) {
    const currentMonth = monthKey(monthRefKey);
    const today = todayKey();
    const tradeId = student.tradeId || '';
    const records = (await fetchStudentRecords(student.id, student.uid)).filter(
      (record) => record.date.slice(0, 7) === currentMonth
    );

    const byDate = new Map();
    records.forEach((record) => {
      if (!byDate.has(record.date)) byDate.set(record.date, []);
      byDate.get(record.date).push(record);
    });

    const days = elapsedMonthDays(monthRefKey, today).map((day) => {
        const dayRecords = byDate.get(day) || [];
        const off = isOffDay(day, extraHolidays, [], tradeId);
        // Off days are non-working regardless of stray records; only
        // applicable working days contribute to attendance counts.
        const status = off ? 'Holiday' : (aggregateRecords(dayRecords) || 'No record');
        const times = summarizeDayTimes(dayRecords);
        return {
          date: day,
          status,
          off,
          inTime: times.inTime,
          outTime: times.outTime,
          inLabel: times.inLabel,
          outLabel: times.outLabel,
          recorded: dayRecords.length > 0
        };
      });

    let present = 0;
    let absent = 0;
    let late = 0;
    let halfDay = 0;
    let holiday = 0;
    let recordedDays = 0;
    days.forEach((day) => {
      if (day.off) {
        holiday += 1;
        return;
      }
      if (day.recorded) recordedDays += 1;
      if (day.status === 'Present') present += 1;
      else if (day.status === 'Absent') absent += 1;
      else if (day.status === 'Late') late += 1;
      else if (day.status === 'Half Day') halfDay += 1;
    });

    const workingDays = days.filter((day) => !day.off).length;
    const presentDays = presentDayEquivalent({ present, late, halfDay });
    const percent = attendancePercent(presentDays, workingDays);

    return {
      days,
      present,
      absent,
      late,
      halfDay,
      leave: 0,
      holiday,
      recordedDays,
      workingDays,
      presentDays,
      totalDays: days.length,
      percent
    };
  },

  async getDaySummary(key, extraHolidays = []) {
    const rows = await this.getAttendanceForDate(key, extraHolidays);
    const total = rows.length;
    const present = rows.filter((row) => row.status === 'Present').length;
    const absent = rows.filter((row) => row.status === 'Absent').length;
    const late = rows.filter((row) => row.status === 'Late').length;
    const halfDay = rows.filter((row) => row.status === 'Half Day').length;
    const holiday = rows.filter((row) => row.status === 'Holiday').length;
    // Students on a holiday for their trade have no applicable working day
    // on this date and are excluded from the denominator.
    const applicable = Math.max(0, total - holiday);
    const presentDays = presentDayEquivalent({ present, late, halfDay });
    const percent = attendancePercent(presentDays, applicable);
    return {
      total,
      applicable,
      present,
      absent,
      late,
      halfDay,
      leave: 0,
      holiday,
      presentDays,
      percent,
      hasRecords: present + absent + late + halfDay > 0
    };
  }
};
