export const IN_TIME_BASE = 8 * 60 + 45; // 08:45
export const OUT_TIME_BASE = 16 * 60; // 16:00

export const dateKey = (d) => {
  const date = d instanceof Date ? d : new Date(d + 'T00:00:00');
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

export const todayKey = () => dateKey(new Date());
export const parseKey = (key) => new Date(key + 'T00:00:00');

export const fmtDate = (key) => {
  if (!key) return '—';
  return parseKey(key).toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  });
};

export const fmtShort = (key) => {
  if (!key) return '—';
  return parseKey(key).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};

export const isSunday = (key) => parseKey(key).getDay() === 0;

export const isFixedHoliday = (key) => {
  const d = parseKey(key);
  if (d.getDay() !== 6) return false; // Saturday only
  const day = d.getDate();
  return day <= 7 || (day >= 15 && day <= 21);
};

// 1st and 3rd Saturday of every month are automatic off days.
export const isSaturdayOff = (key) => isFixedHoliday(key);

export const isRealDateKey = (key) => {
  if (typeof key !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key.trim());
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
};

const holidayEntry = (entry) => {
  try {
    if (typeof entry === 'string') return { date: entry, title: '' };
    if (entry && typeof entry === 'object') {
      return { date: entry.date || '', title: entry.title || entry.name || entry.localName || '' };
    }
    return { date: '', title: '' };
  } catch (err) {
    console.error('Error in holidayEntry:', err);
    return { date: '', title: '' };
  }
};

export const findHolidayEntry = (key, list = []) => {
  try {
    return (list || []).map(holidayEntry).find((entry) => entry.date === key) || null;
  } catch (err) {
    console.error('Error in findHolidayEntry:', err);
    return null;
  }
};

/**
 * Single source of truth for automatic/manual day-off classification.
 * Priority (one winning kind/title per date, so overlapping rules never
 * produce duplicate holiday records): Sunday > Bank holiday >
 * College holiday (manual) > 1st/3rd Saturday off.
 * Colors: Sunday and Bank holiday are red; College holiday and
 * 1st/3rd Saturday off are yellow.
 */
export const classifyDayOff = (key, { collegeHolidays = [], bankHolidays = [] } = {}) => {
  try {
    if (!isRealDateKey(key)) {
      return { key, isOff: false, kind: null, title: '', color: null };
    }
    if (isSunday(key)) {
      return { key, isOff: true, kind: 'sunday', title: 'Weekly off (Sunday)', color: 'red' };
    }
    const bank = findHolidayEntry(key, bankHolidays);
    if (bank) {
      return {
        key,
        isOff: true,
        kind: 'bank-holiday',
        title: bank.title || 'Bank holiday',
        color: 'red'
      };
    }
    const college = findHolidayEntry(key, collegeHolidays);
    if (college) {
      return {
        key,
        isOff: true,
        kind: 'college-holiday',
        title: college.title || 'College holiday',
        color: 'yellow'
      };
    }
    if (isFixedHoliday(key)) {
      return {
        key,
        isOff: true,
        kind: 'saturday-off',
        title: 'Off day (1st/3rd Saturday)',
        color: 'yellow'
      };
    }
    return { key, isOff: false, kind: null, title: '', color: null };
  } catch (err) {
    console.error('Error in classifyDayOff:', err);
    return { key, isOff: false, kind: null, title: '', color: null };
  }
};

export const isDayOff = (key, options) => classifyDayOff(key, options).isOff;

// ---------------------------------------------------------------------------
// Teacher joining date: UI input/display is DD-MM-YYYY; storage stays in the
// existing backend convention (canonical YYYY-MM-DD). Legacy records that
// only carry a joiningYear display as 01-01-<year>.
// ---------------------------------------------------------------------------

export const parseDDMMYYYY = (value) => {
  if (typeof value !== 'string') return null;
  const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(value.trim());
  if (!m) return null;
  const d = Number(m[1]);
  const mo = Number(m[2]);
  const y = Number(m[3]);
  if (y < 1900 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

export const formatDDMMYYYY = (canonical) => {
  if (!isRealDateKey(canonical)) return '';
  return `${canonical.slice(8, 10)}-${canonical.slice(5, 7)}-${canonical.slice(0, 4)}`;
};

export const yearFromCanonicalDate = (canonical) =>
  isRealDateKey(canonical) ? Number(canonical.slice(0, 4)) : null;

export const joiningYearOf = (teacherLike = {}) => {
  const explicit = Number(teacherLike.joiningYear);
  if (Number.isInteger(explicit) && explicit >= 1900 && explicit <= 2100) return explicit;
  return yearFromCanonicalDate(teacherLike.joiningDate);
};

export const joiningDateDisplay = (teacherLike = {}) => {
  const formatted = formatDDMMYYYY(teacherLike.joiningDate);
  if (formatted) return formatted;
  const year = joiningYearOf(teacherLike);
  return year ? `01-01-${year}` : '';
};

export const monthKey = (d) => {
  const date = d instanceof Date ? d : parseKey(d);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
};

export const addMonths = (key, delta) => {
  const d = parseKey(key);
  d.setMonth(d.getMonth() + delta, 1);
  return dateKey(d);
};

export const monthLabel = (key) => {
  return parseKey(key).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
};

export const daysInMonth = (key) => {
  const d = parseKey(key);
  return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
};

export const isFutureDate = (key) => key > todayKey();
export const isFutureMonth = (key) => monthKey(key) > monthKey(todayKey());

export const eachDayOfMonth = (key) => {
  const d = parseKey(key);
  const total = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  const out = [];
  for (let i = 1; i <= total; i++) {
    out.push(dateKey(new Date(d.getFullYear(), d.getMonth(), i)));
  }
  return out;
};

export const addDays = (key, delta) => {
  const d = parseKey(key);
  d.setDate(d.getDate() + delta);
  return dateKey(d);
};

export const fmtTime = (minutes) => {
  if (minutes == null) return '—';
  const h24 = Math.floor(minutes / 60);
  const m = minutes % 60;
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${suffix}`;
};

export const rangeKeys = (from, to) => {
  const out = [];
  let cur = from;
  let guard = 0;
  while (cur <= to && guard < 366) {
    out.push(cur);
    cur = addDays(cur, 1);
    guard++;
  }
  return out;
};
