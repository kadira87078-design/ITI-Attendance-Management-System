import {
  collection,
  doc,
  getDoc,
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
  classifyDayOff,
  eachDayOfMonth,
  monthKey,
  todayKey
} from '../utils/dateUtils';
import { callFunction, fromAttendanceStatus, normalizeError } from './api';
import { studentService } from './studentService';

export const isExtraHoliday = (key, extraHolidays = []) =>
  extraHolidays.some((h) => (typeof h === 'string' ? h : h.date) === key);

// Sundays, bank holidays, manual college holidays and 1st/3rd Saturdays
// are all off days, via the shared classifyDayOff priority rules. Callers
// may pass the merged manual+bank list (HolidayContext.allHolidays) as
// extraHolidays, or pass bankHolidays separately.
export const isOffDay = (key, extraHolidays = [], bankHolidays = []) =>
  classifyDayOff(key, { collegeHolidays: extraHolidays, bankHolidays }).isOff;

const STATUS_PRIORITY = { Present: 3, Late: 2, Absent: 1 };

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

// Lean daily doc (students/{id}/attendance/{date}, only inTime/outTime)
// mapped onto the shared display shape. When a legacy record exists for
// the same date it stays authoritative for status; only times come from
// the lean doc. Lean-only docs derive Present (has in-time) / Absent.
const mapLeanRecord = (docSnap, studentDocId, legacy) => {
  const d = docSnap.data() || {};
  const lean = mapRecord({
    id: docSnap.id,
    studentUid: studentDocId,
    date: docSnap.id,
    inTime: d.inTime,
    outTime: d.outTime,
    status: d.inTime ? 'PRESENT' : 'ABSENT'
  });
  return legacy
    ? {
        ...legacy,
        inTime: lean.inTime,
        outTime: lean.outTime,
        inLabel: lean.inLabel,
        outLabel: lean.outLabel
      }
    : lean;
};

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
        query(collection(db, 'attendance_records'), where('studentUid', '==', key))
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
  try {
    const leanSnap = await getDocs(collection(db, 'students', studentDocId, 'attendance'));
    leanSnap.docs.forEach((docSnap) => {
      byDate.set(docSnap.id, mapLeanRecord(docSnap, studentDocId, byDate.get(docSnap.id)));
    });
  } catch (err) {
    if (byDate.size === 0) {
      throw normalizeError(legacyError || err, 'Could not load attendance records.');
    }
  }
  return Array.from(byDate.values());
};

const fetchStudentDateRecords = async (studentDocId, date, legacyUid) => {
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
      .filter((raw) => raw.date === date)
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
          where('studentUid', '==', key),
          where('date', '==', date)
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
  try {
    const leanSnap = await getDoc(doc(db, 'students', studentDocId, 'attendance', date));
    if (leanSnap.exists()) {
      byDate.set(date, mapLeanRecord(leanSnap, studentDocId, byDate.get(date)));
    }
  } catch (err) {
    if (byDate.size === 0) {
      throw normalizeError(legacyError || err, 'Could not load attendance for this date.');
    }
  }
  return Array.from(byDate.values());
};

const fetchDateRecords = async (date) => {
  // Date-wide attendance comes from the scoped backend report endpoint
  // for every role: teachers cannot run date-wide direct queries under
  // the list rules, and the endpoint overlays lean
  // students/{id}/attendance/{date} times onto legacy records.
  try {
    const data = await callFunction('getAttendanceReportData', { from: date, to: date });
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

const rowFor = (student, date, status, dayRecords = []) => {
  const times = summarizeDayTimes(dayRecords);
  return {
    ...student,
    date,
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
  async markAttendance(date, records = []) {
    const payload = (records || [])
      .map((r) => ({
        studentUid: r.studentUid || r.uid,
        date,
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
          collection(db, 'students', studentDocId, 'attendance'),
          (snapshot) => {
            const merged = new Map(legacyByDate);
            snapshot.docs.forEach((docSnap) => {
              merged.set(
                docSnap.id,
                mapLeanRecord(docSnap, studentDocId, merged.get(docSnap.id))
              );
            });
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
      const status = aggregateRecords(records) || (isOffDay(key, extraHolidays) ? 'Holiday' : null);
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
      const status =
        aggregateRecords(dayRecords) ||
        (isOffDay(key, extraHolidays) ? 'Holiday' : null);
      return rowFor(student, key, status, dayRecords);
    });
  },

  async getStudentDay(student, key, extraHolidays = []) {
    const records = await fetchStudentDateRecords(student.id, key, student.uid);
    const status = aggregateRecords(records) || (isOffDay(key, extraHolidays) ? 'Holiday' : null);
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
    const records = (await fetchStudentRecords(student.id, student.uid)).filter(
      (record) => record.date.slice(0, 7) === currentMonth
    );

    const byDate = new Map();
    records.forEach((record) => {
      if (!byDate.has(record.date)) byDate.set(record.date, []);
      byDate.get(record.date).push(record);
    });

    const days = eachDayOfMonth(monthRefKey)
      .filter((day) => currentMonth < monthKey(today) || day <= today)
      .map((day) => {
        const dayRecords = byDate.get(day) || [];
        const status =
          aggregateRecords(dayRecords) ||
          (isOffDay(day, extraHolidays) ? 'Holiday' : 'No record');
        const times = summarizeDayTimes(dayRecords);
        return {
          date: day,
          status,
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
      if (day.recorded) recordedDays += 1;
      if (day.status === 'Present') present += 1;
      else if (day.status === 'Absent') absent += 1;
      else if (day.status === 'Late') late += 1;
      else if (day.status === 'Half Day') halfDay += 1;
      else if (day.status === 'Holiday') holiday += 1;
    });

    const workingDays = days.filter((day) => !isOffDay(day.date, extraHolidays)).length;
    // HALF_DAY counts as half a present day in the percentage.
    const percent =
      workingDays === 0 ? 0 : Math.round(((present + halfDay * 0.5) / workingDays) * 1000) / 10;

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
    const percent =
      total === 0 ? 0 : Math.round(((present + halfDay * 0.5) / total) * 1000) / 10;
    return {
      total,
      present,
      absent,
      late,
      halfDay,
      leave: 0,
      holiday,
      percent,
      hasRecords: present + absent + late + halfDay > 0
    };
  }
};
