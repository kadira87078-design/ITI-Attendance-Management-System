import { attendanceService } from './attendanceService';
import { studentService } from './studentService';
import { tradeService } from './tradeService';
import { monthKey, parseKey, todayKey } from '../utils/dateUtils';
import { attendanceStatusLabel } from './attendanceRecord';
import {
  STATUS_PRIORITY,
  attendancePercent,
  elapsedMonthDays,
  holidayScopeOf,
  holidayTradeIds,
  isOffDayFor,
  presentDayEquivalent,
  round1
} from '../utils/attendanceMath';

const CACHE_TTL_MS = 5000;
const cache = new Map();

const cached = (key, loader) => {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.promise;
  const promise = loader();
  cache.set(key, { promise, expires: Date.now() + CACHE_TTL_MS });
  promise.catch(() => cache.delete(key));
  return promise;
};

export const invalidateReportCache = () => cache.clear();

const aggregateStatus = (records) => {
  let best = null;
  (records || []).forEach((record) => {
    // `attendanceStatusLabel` maps PRESENT/ABSENT/LATE/HALF_DAY to the
    // display labels used everywhere in the aggregation.
    const status = attendanceStatusLabel(record.status);
    if (!best || (STATUS_PRIORITY[status] || 0) > (STATUS_PRIORITY[best] || 0)) {
      best = status;
    }
  });
  return best;
};

const normalizedTrade = (tradeId) => String(tradeId || '').trim().toUpperCase();

const holidayKey = (extraHolidays = []) =>
  (extraHolidays || [])
    .map((h) => {
      if (typeof h === 'string') return `${h}:GLOBAL:`;
      const scope = holidayScopeOf(h);
      const ids = holidayTradeIds(h).sort().join('+');
      return `${h.date || ''}:${scope}:${ids}`;
    })
    .sort()
    .join(',');

const loadMonthSnapshot = (monthRefKey, extraHolidays = []) => {
  const mk = monthKey(monthRefKey);
  const key = `month:${mk}:${holidayKey(extraHolidays)}`;
  return cached(key, async () => {
    const today = todayKey();
    const days = elapsedMonthDays(monthRefKey, today);
    const rangeStart = `${mk}-01`;
    const [year, month] = mk.split('-').map(Number);
    const lastDay = new Date(year, month, 0).getDate();
    const rangeEnd = `${mk}-${String(lastDay).padStart(2, '0')}`;

    const [students, trades, records] = await Promise.all([
      studentService.getStudents(),
      tradeService.getTrades(),
      attendanceService.getRangeRecords(rangeStart, rangeEnd)
    ]);

    const recordsByStudentDate = new Map();
    records.forEach((record) => {
      if (!recordDateInRange(record.date, rangeStart, rangeEnd)) return;
      const keyForRecord = `${record.studentUid}:${record.date}`;
      if (!recordsByStudentDate.has(keyForRecord)) recordsByStudentDate.set(keyForRecord, []);
      recordsByStudentDate.get(keyForRecord).push(record);
    });

    // Off days are scoped per student trade: GLOBAL holidays, Sundays,
    // bank holidays and 1st/3rd Saturdays apply to everyone, while TRADE
    // holidays apply only to students of the listed trades.
    const offDaysByTrade = new Map();
    students.forEach((student) => {
      const tradeKey = normalizedTrade(student.tradeId);
      if (!offDaysByTrade.has(tradeKey)) {
        offDaysByTrade.set(
          tradeKey,
          new Set(days.filter((day) => isOffDayFor(day, extraHolidays, [], student.tradeId || '')))
        );
      }
    });

    return {
      monthKey: mk,
      days,
      extraHolidays,
      students,
      trades,
      records,
      recordsByStudentDate,
      offDaysByTrade
    };
  });
};

const recordDateInRange = (dateKey, start, end) => dateKey >= start && dateKey <= end;

// Attendance records are keyed by the identity stored on the record
// (student document ID for sync/new-format records, Auth UID for legacy
// manual records), while the student list carries both identifiers.
// Look up under every identity the student is known by so records are
// never missed because of the keying difference.
const recordsForStudentDay = (snapshot, student, day) => {
  const keys = [student.id, student.studentDocId, student.studentKey, student.uid, student.authUid];
  for (const key of keys) {
    if (!key) continue;
    const records = snapshot.recordsByStudentDate.get(`${key}:${day}`);
    if (records) return records;
  }
  return undefined;
};

const offDaysForStudent = (snapshot, student) =>
  snapshot.offDaysByTrade.get(normalizedTrade(student.tradeId)) || new Set();

/**
 * Per-student monthly aggregate for the elapsed days of the selected month,
 * using the single approved formula:
 *   (Present + 0.5 * Half Day) / applicable working days * 100.
 * Late is a recorded status but is not credited as a present day.
 */
const studentMonthStats = (snapshot, student) => {
  const offDays = offDaysForStudent(snapshot, student);
  let present = 0;
  let absent = 0;
  let late = 0;
  let halfDay = 0;
  let recordedDays = 0;
  let workingDays = 0;

  snapshot.days.forEach((day) => {
    if (offDays.has(day)) return;
    workingDays += 1;
    const records = recordsForStudentDay(snapshot, student, day);
    const status = records ? aggregateStatus(records) : null;
    if (!status) return;
    recordedDays += 1;
    if (status === 'Present') present += 1;
    else if (status === 'Absent') absent += 1;
    else if (status === 'Late') late += 1;
    else if (status === 'Half Day') halfDay += 1;
  });

  const presentDays = presentDayEquivalent({ present, late, halfDay });
  return {
    present,
    absent,
    late,
    halfDay,
    presentDays,
    recordedDays,
    workingDays,
    percent: attendancePercent(presentDays, workingDays)
  };
};

const currentMonthDayStats = (snapshot) => {
  const byDay = new Map();
  snapshot.days.forEach((day) => {
    byDay.set(day, { present: 0, absent: 0, late: 0, halfDay: 0, recorded: 0, applicable: 0 });
  });

  snapshot.students.forEach((student) => {
    const offDays = offDaysForStudent(snapshot, student);
    snapshot.days.forEach((day) => {
      if (offDays.has(day)) return;
      const entry = byDay.get(day);
      if (!entry) return;
      entry.applicable += 1;
      const records = recordsForStudentDay(snapshot, student, day);
      const status = records ? aggregateStatus(records) : null;
      if (!status) return;
      entry.recorded += 1;
      if (status === 'Present') entry.present += 1;
      else if (status === 'Absent') entry.absent += 1;
      else if (status === 'Late') entry.late += 1;
      else if (status === 'Half Day') entry.halfDay += 1;
    });
  });

  return byDay;
};

const studentPercentForTrade = (snapshot, tradeCode) => {
  const wanted = normalizedTrade(tradeCode);
  const students = snapshot.students.filter((student) => normalizedTrade(student.tradeId) === wanted);
  if (!students.length) return { total: 0, present: 0, late: 0, halfDay: 0, working: 0, percent: 0 };

  let present = 0;
  let late = 0;
  let halfDay = 0;
  let presentDays = 0;
  let working = 0;
  students.forEach((student) => {
    const stats = studentMonthStats(snapshot, student);
    present += stats.present;
    late += stats.late;
    halfDay += stats.halfDay;
    presentDays += stats.presentDays;
    working += stats.workingDays;
  });

  return {
    total: students.length,
    present,
    late,
    halfDay,
    working,
    percent: attendancePercent(presentDays, working)
  };
};

const instituteMonthSummary = (snapshot) => {
  let present = 0;
  let absent = 0;
  let late = 0;
  let halfDay = 0;
  let recordedDays = 0;
  let totalPresentDays = 0;
  let applicableWorkingDays = 0;
  const instituteWorkingDays = new Set();

  snapshot.students.forEach((student) => {
    const stats = studentMonthStats(snapshot, student);
    const offDays = offDaysForStudent(snapshot, student);
    present += stats.present;
    absent += stats.absent;
    late += stats.late;
    halfDay += stats.halfDay;
    recordedDays += stats.recordedDays;
    totalPresentDays += stats.presentDays;
    applicableWorkingDays += stats.workingDays;
    snapshot.days.forEach((day) => {
      if (!offDays.has(day)) instituteWorkingDays.add(day);
    });
  });

  return {
    totalStudents: snapshot.students.length,
    totalPresent: present,
    totalAbsent: absent,
    totalLate: late,
    halfDay,
    totalPresentDays,
    recordedDays,
    workingDays: instituteWorkingDays.size,
    applicableWorkingDays,
    percent: attendancePercent(totalPresentDays, applicableWorkingDays)
  };
};

export const reportService = {
  async getTradeStatsForDate(key, extraHolidays = []) {
    const cacheKey = `day:${key}:${holidayKey(extraHolidays)}`;
    return cached(cacheKey, async () => {
      const [trades, students, rows] = await Promise.all([
        tradeService.getTrades(),
        studentService.getStudents(),
        attendanceService.getAttendanceForDate(key, extraHolidays)
      ]);

      const rowsByUid = new Map(rows.map((row) => [row.uid, row]));

      return trades.map((trade) => {
        const tradeStudents = students.filter((student) => student.tradeId === trade.code);
        let present = 0;
        let absent = 0;
        let late = 0;
        let halfDay = 0;
        let holiday = 0;
        tradeStudents.forEach((student) => {
          const status = rowsByUid.get(student.uid)?.status;
          if (status === 'Present') present += 1;
          else if (status === 'Absent') absent += 1;
          else if (status === 'Late') late += 1;
          else if (status === 'Half Day') halfDay += 1;
          else if (status === 'Holiday') holiday += 1;
        });
        // Students whose trade is off on this date have no applicable
        // working day today, so they stay out of the denominator.
        const applicable = Math.max(0, tradeStudents.length - holiday);
        return {
          ...trade,
          total: tradeStudents.length,
          present,
          absent,
          late,
          halfDay,
          holiday,
          applicable,
          leave: 0,
          percent: attendancePercent(presentDayEquivalent({ present, late, halfDay }), applicable)
        };
      });
    });
  },

  async getMonthPercentForTrade(code, monthRefKey, extraHolidays = []) {
    const snapshot = await loadMonthSnapshot(monthRefKey, extraHolidays);
    return studentPercentForTrade(snapshot, code).percent;
  },

  async getMonthTrend(monthRefKey, extraHolidays = []) {
    const snapshot = await loadMonthSnapshot(monthRefKey, extraHolidays);
    const byDay = currentMonthDayStats(snapshot);

    return snapshot.days.map((day) => {
      const label = String(parseKey(day).getDate());
      const entry = byDay.get(day);
      if (!entry || entry.applicable === 0) {
        return { date: day, label, percent: null, holiday: true };
      }
      return {
        date: day,
        label,
        percent: attendancePercent(presentDayEquivalent(entry), entry.applicable),
        holiday: false,
        noRecords: entry.recorded === 0
      };
    });
  },

  async getInstituteMonthPercent(monthRefKey, extraHolidays = []) {
    const snapshot = await loadMonthSnapshot(monthRefKey, extraHolidays);
    return instituteMonthSummary(snapshot).percent;
  },

  // Combined performance across every student visible to the caller for
  // the selected month. Reuses the shared month snapshot: records are
  // grouped by student+date and reduced to one aggregated status per
  // student-day (no double counting), each student's own trade-scoped off
  // days are excluded, and the percentage uses the single approved formula
  // (Present + 0.5 * Half Day) / applicable working days.
  async getAllStudentsPerformance(monthRefKey, extraHolidays = []) {
    const snapshot = await loadMonthSnapshot(monthRefKey, extraHolidays);
    return instituteMonthSummary(snapshot);
  },

  async getTopBottomTrades(monthRefKey, extraHolidays = []) {
    const snapshot = await loadMonthSnapshot(monthRefKey, extraHolidays);
    const withPct = snapshot.trades.map((trade) => ({
      ...trade,
      percent: studentPercentForTrade(snapshot, trade.code).percent
    }));
    const sorted = [...withPct].sort((a, b) => b.percent - a.percent);
    return { top5: sorted.slice(0, 5), bottom5: [...sorted].reverse().slice(0, 5) };
  },

  async getWatchlist(monthRefKey, extraHolidays = [], threshold = 75, limit = 12) {
    const snapshot = await loadMonthSnapshot(monthRefKey, extraHolidays);
    const rows = [];

    snapshot.students.forEach((student) => {
      const stats = studentMonthStats(snapshot, student);
      if (stats.workingDays === 0) return;
      if (stats.percent < threshold) {
        rows.push({
          ...student,
          percent: stats.percent,
          present: stats.present,
          absent: stats.absent,
          late: stats.late,
          halfDay: stats.halfDay,
          presentDays: stats.presentDays,
          recordedDays: stats.recordedDays,
          workingDays: stats.workingDays
        });
      }
    });

    rows.sort((a, b) => a.percent - b.percent);
    return rows.slice(0, limit);
  }
};

export { round1 };
