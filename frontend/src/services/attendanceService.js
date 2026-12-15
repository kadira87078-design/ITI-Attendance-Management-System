import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '../firebase/client';
import { getSessionRole, getSessionUid } from '../firebase/session';
import {
  eachDayOfMonth,
  isFixedHoliday,
  isSunday,
  monthKey,
  todayKey
} from '../utils/dateUtils';
import { fromAttendanceStatus, normalizeError } from './api';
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

const recordDate = (record) => {
  if (typeof record.date === 'string') return record.date;
  if (record.date?.toDate) {
    return record.date.toDate().toISOString().slice(0, 10);
  }
  return '';
};

const mapRecord = (record) => ({
  id: record.id,
  studentUid: record.studentUid,
  date: recordDate(record),
  status: fromAttendanceStatus(record.status),
  backendStatus: record.status,
  subjectId: record.subjectId || '',
  markedBy: record.markedBy || '',
  classGroupId: record.classGroupId || null,
  notes: record.notes || ''
});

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

const rowFor = (student, date, status) => ({
  ...student,
  date,
  status: status || 'No record',
  inTime: null,
  outTime: null,
  inLabel: '—',
  outLabel: '—'
});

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
      return [rowFor(student, key, status)];
    }

    const [students, records] = await Promise.all([
      studentService.getStudents(),
      fetchDateRecords(key)
    ]);

    const byStudent = groupByStudent(records);

    return students.map((student) => {
      const status =
        aggregateRecords(byStudent.get(student.uid) || []) ||
        (isOffDay(key, extraHolidays) ? 'Holiday' : null);
      return rowFor(student, key, status);
    });
  },

  async getStudentDay(student, key, extraHolidays = []) {
    const records = await fetchStudentDateRecords(student.uid, key);
    const status = aggregateRecords(records) || (isOffDay(key, extraHolidays) ? 'Holiday' : null);
    return {
      studentId: student.id,
      roll: student.rollNumber,
      date: key,
      status: status || 'No record',
      inTime: null,
      outTime: null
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
        return {
          date: day,
          status,
          inTime: null,
          outTime: null,
          recorded: dayRecords.length > 0
        };
      });

    let present = 0;
    let absent = 0;
    let late = 0;
    let holiday = 0;
    let recordedDays = 0;
    days.forEach((day) => {
      if (day.recorded) recordedDays += 1;
      if (day.status === 'Present') present += 1;
      else if (day.status === 'Absent') absent += 1;
      else if (day.status === 'Late') late += 1;
      else if (day.status === 'Holiday') holiday += 1;
    });

    const workingDays = days.filter((day) => !isOffDay(day.date, extraHolidays)).length;
    const percent = workingDays === 0 ? 0 : Math.round((present / workingDays) * 1000) / 10;

    return {
      days,
      present,
      absent,
      late,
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
    const holiday = rows.filter((row) => row.status === 'Holiday').length;
    const leave = rows.filter((row) => row.status === 'Leave').length;
    const unrecorded = rows.filter((row) => row.status === 'No record').length;
    const percent = total === 0 ? 0 : Math.round((present / total) * 1000) / 10;
    return {
      total,
      present,
      absent,
      late,
      leave,
      holiday,
      unrecorded,
      percent,
      hasRecords: present + absent + late + leave > 0
    };
  }
};
