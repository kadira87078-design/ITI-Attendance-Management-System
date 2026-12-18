import { attendanceService, isOffDay } from './attendanceService';
import { studentService } from './studentService';
import { tradeService } from './tradeService';
import { eachDayOfMonth, monthKey, parseKey, todayKey } from '../utils/dateUtils';
import { attendanceStatusLabel } from './attendanceRecord';

const round1 = (n) => Math.round(n * 10) / 10;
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

const STATUS_WEIGHT = { Present: 3, Late: 2, Absent: 1 };

const aggregateStatus = (records) => {
  let best = null;
  records.forEach((record) => {
    const status = attendanceStatusLabel(record.status);
    if (!best || (STATUS_WEIGHT[status] || 0) > (STATUS_WEIGHT[best] || 0)) {
      best = status;
    }
  });
  return best;
};

const elapsedDays = (monthRefKey, today) => {
  const mk = monthKey(monthRefKey);
  return eachDayOfMonth(monthRefKey).filter((day) => mk < monthKey(today) || day <= today);
};

const holidayKey = (extraHolidays = []) =>
  extraHolidays
    .map((h) => (typeof h === 'string' ? h : h.date))
    .filter(Boolean)
    .sort()
    .join(',');

const loadMonthSnapshot = (monthRefKey, extraHolidays = []) => {
  const mk = monthKey(monthRefKey);
  const key = `month:${mk}:${holidayKey(extraHolidays)}`;
  return cached(key, async () => {
    const today = todayKey();
    const days = elapsedDays(monthRefKey, today);
    const monthEnd = new Date(parseKey(`${mk}-01`).getFullYear(), parseKey(`${mk}-01`).getMonth() + 1, 0)
      .getDate();
    const rangeStart = `${mk}-01`;
    const rangeEnd = `${mk}-${String(monthEnd).padStart(2, '0')}`;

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

    const offDaySet = new Set(days.filter((day) => isOffDay(day, extraHolidays)));
    const workingDays = days.filter((day) => !offDaySet.has(day));

    return {
      monthKey: mk,
      days,
      workingDays,
      offDaySet,
      students,
      trades,
      records,
      recordsByStudentDate
    };
  });
};

const recordDateInRange = (date, start, end) => date >= start && date <= end;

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

const currentMonthDayStats = (snapshot) => {
  const byDay = new Map();
  snapshot.days.forEach((day) => {
    if (snapshot.offDaySet.has(day)) return;
    byDay.set(day, { present: 0, absent: 0, late: 0, halfDay: 0, recorded: 0 });
  });

  snapshot.recordsByStudentDate.forEach((records, key) => {
    const date = key.slice(key.indexOf(':') + 1);
    if (!byDay.has(date)) return;
    const status = aggregateStatus(records);
    if (!status) return;
    const entry = byDay.get(date);
    entry.recorded += 1;
    if (status === 'Present') entry.present += 1;
    else if (status === 'Absent') entry.absent += 1;
    else if (status === 'Late') entry.late += 1;
    else if (status === 'Half Day') entry.halfDay += 1;
  });

  return byDay;
};

const studentPercentForTrade = (snapshot, tradeCode) => {
  const students = snapshot.students.filter((student) => student.tradeId === tradeCode);
  if (!students.length) return { total: 0, present: 0, working: 0, percent: 0 };

  let present = 0;
  let halfDay = 0;
  students.forEach((student) => {
    snapshot.days.forEach((day) => {
      if (snapshot.offDaySet.has(day)) return;
      const records = recordsForStudentDay(snapshot, student, day);
      const status = records ? aggregateStatus(records) : null;
      if (status === 'Present') present += 1;
      else if (status === 'Half Day') halfDay += 1;
    });
  });

  const working = students.length * snapshot.workingDays.length;
  return {
    total: students.length,
    present,
    halfDay,
    working,
    percent: working === 0 ? 0 : round1(((present + halfDay * 0.5) / working) * 100)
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
        tradeStudents.forEach((student) => {
          const status = rowsByUid.get(student.uid)?.status;
          if (status === 'Present') present += 1;
          else if (status === 'Absent') absent += 1;
          else if (status === 'Late') late += 1;
          else if (status === 'Half Day') halfDay += 1;
        });
        return {
          ...trade,
          total: tradeStudents.length,
          present,
          absent,
          late,
          halfDay,
          leave: 0,
          percent: tradeStudents.length
            ? round1(((present + halfDay * 0.5) / tradeStudents.length) * 100)
            : 0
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
      if (snapshot.offDaySet.has(day)) {
        return { date: day, label, percent: null, holiday: true };
      }
      const entry = byDay.get(day);
      if (!entry || entry.recorded === 0) {
        return { date: day, label, percent: null, holiday: false, noRecords: true };
      }
      return {
        date: day,
        label,
        percent: round1(((entry.present + (entry.halfDay || 0) * 0.5) / entry.recorded) * 100),
        holiday: false
      };
    });
  },

  async getInstituteMonthPercent(monthRefKey, extraHolidays = []) {
    const snapshot = await loadMonthSnapshot(monthRefKey, extraHolidays);
    let present = 0;
    snapshot.recordsByStudentDate.forEach((records) => {
      if (aggregateStatus(records) === 'Present') present += 1;
    });
    const working = snapshot.students.length * snapshot.workingDays.length;
    return working === 0 ? 0 : round1((present / working) * 100);
  },

  // Combined performance across every student visible to the caller for
  // the selected month. Reuses the shared month snapshot: records are
  // grouped by student+date and reduced to one aggregated status per
  // student-day (no double counting), off days are excluded, and the
  // percentage uses the same formula as the per-trade month stats
  // (present + half-day*0.5 over students*workingDays).
  async getAllStudentsPerformance(monthRefKey, extraHolidays = []) {
    const snapshot = await loadMonthSnapshot(monthRefKey, extraHolidays);

    let present = 0;
    let absent = 0;
    let late = 0;
    let halfDay = 0;

    snapshot.students.forEach((student) => {
      snapshot.workingDays.forEach((day) => {
        const records = recordsForStudentDay(snapshot, student, day);
        const status = records ? aggregateStatus(records) : null;
        if (status === 'Present') present += 1;
        else if (status === 'Absent') absent += 1;
        else if (status === 'Late') late += 1;
        else if (status === 'Half Day') halfDay += 1;
      });
    });

    const working = snapshot.students.length * snapshot.workingDays.length;
    return {
      totalStudents: snapshot.students.length,
      totalPresent: present,
      totalAbsent: absent,
      totalLate: late,
      halfDay,
      workingDays: snapshot.workingDays.length,
      percent: working === 0 ? 0 : round1(((present + halfDay * 0.5) / working) * 100)
    };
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
      let present = 0;
      let absent = 0;
      let late = 0;
      let recordedDays = 0;

      snapshot.days.forEach((day) => {
        if (snapshot.offDaySet.has(day)) return;
        const records = recordsForStudentDay(snapshot, student, day);
        const status = records ? aggregateStatus(records) : null;
        if (!status) return;
        recordedDays += 1;
        if (status === 'Present') present += 1;
        else if (status === 'Absent') absent += 1;
        else if (status === 'Late') late += 1;
      });

      if (recordedDays === 0) return;
      const percent = round1((present / recordedDays) * 100);
      if (percent < threshold) {
        rows.push({
          ...student,
          percent,
          present,
          absent,
          late,
          recordedDays,
          workingDays: snapshot.workingDays.length
        });
      }
    });

    rows.sort((a, b) => a.percent - b.percent);
    return rows.slice(0, limit);
  }
};
