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
