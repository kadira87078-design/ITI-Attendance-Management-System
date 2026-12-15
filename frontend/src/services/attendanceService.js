import { collection, getDocs, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../firebase/client';
import { getSessionRole, getSessionUid } from '../firebase/session';
import { normalizeAttendanceRecord, summarizeDayTimes } from './attendanceRecord';
import {
  addDays,
  eachDayOfMonth,
  isFixedHoliday,
  isSunday,
  monthKey,
  todayKey
} from '../utils/dateUtils';
import { callFunction, fromAttendanceStatus, normalizeError } from './api';
import { studentService } from './studentService';

export const isExtraHoliday = (key, extraHolidays = []) =>
  extraHolidays.some((h) => (typeof h === 'string' ? h : h.date) === key);

export const isOffDay = (key, extraHolidays = []) =>
  isSunday(key) || isFixedHoliday(key) || isExtraHoliday(key, extraHolidays);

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

const fetchStudentRecords = async (studentUid) => {
  try {
    const snapshot = await getDocs(
      query(collection(db, 'attendance_records'), where('studentUid', '==', studentUid))
    );
    return snapshot.docs.map((docSnap) => mapRecord({ id: docSnap.id, ...docSnap.data() }));
  } catch (err) {
    throw normalizeError(err, 'Could not load attendance records.');
  }
};

const fetchStudentDateRecords = async (studentUid, date) => {
  try {
    const snapshot = await getDocs(
      query(
        collection(db, 'attendance_records'),
        where('studentUid', '==', studentUid),
        where('date', '==', date)
      )
    );
    return snapshot.docs.map((docSnap) => mapRecord({ id: docSnap.id, ...docSnap.data() }));
  } catch (err) {
    throw normalizeError(err, 'Could not load attendance for this date.');
  }
};

const fetchDateRecords = async (date) => {
  // Teachers cannot run date-wide direct queries: attendance list rules
  // dereference resource.data.studentUid, which is undefined (409
  // evaluation error) when the query does not constrain studentUid. The
  // backend report endpoint enforces the teacher's assigned scope.
  if ((await getSessionRole()) === 'teacher') {
    try {
      const data = await callFunction('getAttendanceReportData', { from: date, to: date });
      return (data.records || []).map((record) => mapRecord(record));
    } catch (err) {
      throw normalizeError(err, 'Could not load attendance for this date.');
    }
  }
  try {
    const snapshot = await getDocs(
      query(collection(db, 'attendance_records'), where('date', '==', date))
    );
    return snapshot.docs.map((docSnap) => mapRecord({ id: docSnap.id, ...docSnap.data() }));
  } catch (err) {
    throw normalizeError(err, 'Could not load attendance for this date.');
  }
};

const fetchRangeRecords = async (start, end) => {
  // Same teacher list-rules limitation as fetchDateRecords. The backend
  // endpoint is teacher-scoped and capped at 62 days per request, so
  // larger ranges are fetched in sequential windows and merged.
  if ((await getSessionRole()) === 'teacher') {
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
  }
  try {
    const snapshot = await getDocs(
      query(
        collection(db, 'attendance_records'),
        where('date', '>=', start),
        where('date', '<=', end)
      )
    );
    return snapshot.docs.map((docSnap) => mapRecord({ id: docSnap.id, ...docSnap.data() }));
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
  subscribeToStudentRecords(studentUid, onData, onError) {
    const sessionUid = getSessionUid();
    if (!studentUid || !sessionUid || studentUid !== sessionUid) {
      const err = new Error('You can only subscribe to your own attendance records.');
      err.code = 'permission-denied';
      if (onError) onError(normalizeError(err, 'Could not subscribe to attendance records.'));
      return () => {};
    }
    const recordsQuery = query(
      collection(db, 'attendance_records'),
      where('studentUid', '==', studentUid)
    );
    return onSnapshot(
      recordsQuery,
      (snapshot) => {
        const records = snapshot.docs
          .map((docSnap) => mapRecord({ id: docSnap.id, ...docSnap.data() }))
          .filter((record) => record.studentUid === studentUid);
        if (onData) onData(records);
      },
      (err) => {
        if (onError) {
          onError(normalizeError(err, 'Could not subscribe to attendance records.'));
        }
      }
    );
  },

  /** Raw records for a date range, or the signed-in student's own records. */
  async getRangeRecords(start, end) {
    const role = await getSessionRole();
    const uid = getSessionUid();
    if (!uid) return [];

    if (role === 'student') {
      const own = await fetchStudentRecords(uid);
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
      const records = await fetchStudentDateRecords(uid, key);
      const status = aggregateRecords(records) || (isOffDay(key, extraHolidays) ? 'Holiday' : null);
      return [rowFor(student, key, status, records)];
    }

    const [students, records] = await Promise.all([
      studentService.getStudents(),
      fetchDateRecords(key)
    ]);

    const byStudent = groupByStudent(records);

    return students.map((student) => {
      const dayRecords = byStudent.get(student.uid) || [];
      const status =
        aggregateRecords(dayRecords) ||
        (isOffDay(key, extraHolidays) ? 'Holiday' : null);
      return rowFor(student, key, status, dayRecords);
    });
  },

  async getStudentDay(student, key, extraHolidays = []) {
    const records = await fetchStudentDateRecords(student.uid, key);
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
    const records = (await fetchStudentRecords(student.uid)).filter(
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
