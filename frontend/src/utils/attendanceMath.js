// Shared, pure attendance-percentage helpers.
//
// Single source of truth for the approved formula used by the dashboards,
// monthly summaries and reports:
//
//   Attendance % = Present Days / Applicable Working Days * 100
//   Applicable Working Days = Scheduled Working Days - Applicable Holidays
//
// Where:
//   - Scheduled Working Days are elapsed days in the selected range that are
//     not Sundays, 1st/3rd Saturdays or bank holidays.
//   - Applicable Holidays are all GLOBAL holidays plus TRADE holidays whose
//     tradeIds include the student's trade. Only elapsed scheduled days can
//     become working days, so a holiday landing on an automatic off day
//     (Sunday / 1st/3rd Saturday / bank holiday) is never subtracted twice.
//     Holidays outside the selected range and future days never affect the
//     result because callers only pass elapsed days in range.
//   - Present counts 1, Half Day counts 0.5, Late and Absent count 0.
//     Late remains a recorded status and its day stays in the denominator,
//     but it is not credited as a present day (matching the reports).
//   - A no-record elapsed working day counts as 0 present but stays in the
//     denominator (it is never treated as Absent).
//   - A zero denominator yields 0 (never NaN/Infinity).
import { classifyDayOff, eachDayOfMonth, monthKey, todayKey } from './dateUtils.js';

export const STATUS_WEIGHTS = {
  Present: 1,
  Late: 0,
  'Half Day': 0.5,
  Absent: 0
};

export const STATUS_PRIORITY = {
  Present: 4,
  Late: 3,
  'Half Day': 2,
  Absent: 1
};

export const round1 = (n) => Math.round(n * 10) / 10;

export const holidayScopeOf = (holiday) => {
  try {
    if (!holiday || typeof holiday !== 'object') return 'GLOBAL';
    return String(holiday.scope || 'GLOBAL').trim().toUpperCase() === 'TRADE' ? 'TRADE' : 'GLOBAL';
  } catch (err) {
    console.error('Error in holidayScopeOf:', err);
    return 'GLOBAL';
  }
};

export const holidayTradeIds = (holiday) => {
  try {
    if (!holiday || typeof holiday !== 'object') return [];
    const raw = Array.isArray(holiday.tradeIds)
      ? holiday.tradeIds
      : holiday.tradeId
        ? [holiday.tradeId]
        : [];
    return [...new Set(raw.map((t) => String(t || '').trim().toUpperCase()).filter(Boolean))];
  } catch (err) {
    console.error('Error in holidayTradeIds:', err);
    return [];
  }
};

/**
 * Whether a holiday applies to a student of `tradeId`.
 * GLOBAL holidays apply to everyone. TRADE holidays apply only to the listed
 * trades (case-insensitive). A legacy TRADE holiday with no tradeIds behaves
 * like GLOBAL, matching the backend listHolidays visibility rule.
 */
export const isHolidayApplicable = (holiday, tradeId = '') => {
  try {
    if (!holiday) return false;
    if (holidayScopeOf(holiday) !== 'TRADE') return true;
    const ids = holidayTradeIds(holiday);
    if (!ids.length) return true;
    const myTrade = String(tradeId || '').trim().toUpperCase();
    return !!myTrade && ids.includes(myTrade);
  } catch (err) {
    console.error('Error in isHolidayApplicable:', err);
    return false;
  }
};

export const applicableHolidaysFor = (holidays = [], tradeId = '') => {
  try {
    return (holidays || []).filter((holiday) => isHolidayApplicable(holiday, tradeId));
  } catch (err) {
    console.error('Error in applicableHolidaysFor:', err);
    return [];
  }
};

/** True when `key` is an off day for a student of `tradeId`. */
export const isOffDayFor = (key, holidays = [], bankHolidays = [], tradeId = '') =>
  classifyDayOff(key, {
    collegeHolidays: applicableHolidaysFor(holidays, tradeId),
    bankHolidays
  }).isOff;

/** Working days for one student's trade among the supplied elapsed days. */
export const workingDaysForTrade = (days = [], holidays = [], bankHolidays = [], tradeId = '') =>
  (days || []).filter((day) => !isOffDayFor(day, holidays, bankHolidays, tradeId));

/** Elapsed calendar days of a month: whole past months, up-to-today for the current month. */
export const elapsedMonthDays = (monthRefKey, today = todayKey()) => {
  const mk = monthKey(monthRefKey);
  return eachDayOfMonth(monthRefKey).filter(
    (day) => mk < monthKey(today) || day <= today
  );
};

/**
 * Weighted present-day equivalent for raw status counts:
 * Present counts 1, Half Day counts 0.5 and Late/Absent count 0.
 * Late remains a recorded status and its day stays in the working-day
 * denominator, but it is not credited as a present day (matching the
 * approved reports formula).
 */
export const presentDayEquivalent = ({ present = 0, late = 0, halfDay = 0 } = {}) =>
  present + (halfDay * 0.5);

/** Approved percentage formula with a zero-division guard and 1-decimal rounding. */
export const attendancePercent = (presentEquivalent = 0, workingDays = 0) => {
  const numerator = Number(presentEquivalent);
  const denominator = Number(workingDays);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return 0;
  }
  return round1((numerator / denominator) * 100);
};

/** Aggregate one student-day's records using the shared status priority. */
export const aggregateDayStatus = (statuses = []) => {
  let best = null;
  let bestWeight = 0;
  (statuses || []).forEach((status) => {
    const weight = STATUS_PRIORITY[status] || 0;
    if (weight > bestWeight) {
      best = status;
      bestWeight = weight;
    }
  });
  return best;
};
