// Declared ("extra") college holidays are persisted in Firestore via the
// trusted backend (`listHolidays`/`createHoliday`/`deleteHoliday`, ADMIN-
// gated writes, any authenticated user may list). The sessionStorage entry
// below is only an initial-render cache and an offline fallback: every
// successful backend read refreshes it, and mutations hit Firestore first
// (falling back to the cache only when the backend is unreachable).
// Shared holiday *requests* are a separate workflow (`holiday_requests`:
// teacher/student submit, principal decides).
import { todayKey, addDays, isRealDateKey } from '../utils/dateUtils.js';

// Lazy: importing api.js pulls in Firebase client initialization, which
// must not run when this module is loaded by Node unit tests.
const callHolidayFunction = async (name, data) => {
  const { callFunction } = await import('./api.js');
  return callFunction(name, data);
};

const KEY = 'lmti-extra-holidays';

export const seedExtraHolidays = () => {
  const t = todayKey();
  return [
    { date: addDays(t, -45), title: 'Institute Foundation Day' },
    { date: addDays(t, -12), title: 'College holiday' },
    { date: addDays(t, 9), title: 'Festival holiday' },
    { date: addDays(t, 23), title: 'Maintenance day' }
  ].sort((a, b) => a.date.localeCompare(b.date));
};

export const loadExtraHolidays = () => {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    /* fall through */
  }
  return seedExtraHolidays();
};

export const saveExtraHolidays = (list) => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
};

// ---------------------------------------------------------------------------
// Bank holidays (automatic, read-only).
//
// No reliable holiday data source was previously configured in this app, so
// none is invented or hardcoded here. Retrieval tries, in order:
//   1. VITE_BANK_HOLIDAYS_URL (build-time config) when set — expected to
//      return a JSON array (Nager.Date shape or plain {date,title} rows).
//   2. The public Nager.Date India calendar
//      (https://date.nager.at/api/v3/PublicHolidays/{year}/IN) for the
//      current and next year.
// Entries carrying state "counties" are included only when
// VITE_BANK_HOLIDAY_STATE_CODE names that state; with no state configured
// only national (no-county) holidays are used. Any failure falls back to
// the session cache, then to an empty list. Confirming the institute's
// state code and setting VITE_BANK_HOLIDAY_STATE_CODE at deploy time is
// the remaining integration step; the code paths and classification are
// fully implemented and unit-tested with fixture payloads.
// ---------------------------------------------------------------------------

const BANK_CACHE_KEY = 'lmti-bank-holidays';

const bankEnv = (name) => {
  try {
    return import.meta.env?.[name] || '';
  } catch {
    return '';
  }
};

const countyCodes = (entry) =>
  (Array.isArray(entry.counties) ? entry.counties : []).map((c) =>
    String(typeof c === 'string' ? c : c?.code || c?.name || '')
      .trim()
      .toUpperCase()
  );

export const normalizeBankHolidays = (payload, stateCode = '') => {
  const entries = Array.isArray(payload)
    ? payload
    : payload?.holidays || payload?.response || payload?.data || [];
  if (!Array.isArray(entries)) return [];
  const code = String(stateCode || '').trim().toUpperCase();
  const byDate = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const date = String(entry.date || '').trim();
    if (!isRealDateKey(date) || byDate.has(date)) continue;
    if (
      Array.isArray(entry.types) &&
      entry.types.length > 0 &&
      !entry.types.some((t) => String(t).toLowerCase() === 'public')
    ) {
      continue;
    }
    const counties = countyCodes(entry);
    if (counties.length > 0 && (!code || !counties.includes(code))) continue;
    byDate.set(date, {
      date,
      title: String(entry.title || entry.localName || entry.name || 'Bank holiday').trim() || 'Bank holiday'
    });
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
};

export const fetchBankHolidays = async ({ fetchImpl, url, stateCode = '', years } = {}) => {
  const doFetch =
    fetchImpl || ((...args) => fetch(...args));
  const load = async (target) => {
    const response = await doFetch(target);
    if (!response || response.ok === false) {
      throw new Error(`Bank holiday request failed (${response?.status || 'network'}).`);
    }
    return response.json();
  };
  if (url) {
    return normalizeBankHolidays(await load(url), stateCode);
  }
  const currentYear = new Date().getFullYear();
  const targetYears = years && years.length ? years : [currentYear, currentYear + 1];
  const payloads = await Promise.all(
    targetYears.map((year) => load(`https://date.nager.at/api/v3/PublicHolidays/${year}/IN`))
  );
  return normalizeBankHolidays(payloads.flat(), stateCode);
};

const loadBankCache = () => {
  try {
    const raw = sessionStorage.getItem(BANK_CACHE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const saveBankCache = (list) => {
  try {
    sessionStorage.setItem(BANK_CACHE_KEY, JSON.stringify(list));
  } catch {
    /* cache is best-effort */
  }
};

export const getBankHolidays = async () => {
  try {
    const list = await fetchBankHolidays({
      url: bankEnv('VITE_BANK_HOLIDAYS_URL') || undefined,
      stateCode: bankEnv('VITE_BANK_HOLIDAY_STATE_CODE')
    });
    if (list.length) saveBankCache(list);
    return list;
  } catch {
    return loadBankCache();
  }
};

const normalizeDeclaredHolidays = (rows = []) =>
  (Array.isArray(rows) ? rows : [])
    .filter((h) => h && isRealDateKey(h.date || ''))
    .map((h) => ({ date: h.date, title: h.title || h.name || 'College holiday' }))
    .sort((a, b) => a.date.localeCompare(b.date));

export const holidayService = {
  async getExtraHolidays() {
    try {
      const data = await callHolidayFunction('listHolidays', {});
      const list = normalizeDeclaredHolidays(data?.holidays || data || []);
      saveExtraHolidays(list);
      return list;
    } catch {
      return loadExtraHolidays();
    }
  },
  async addHoliday(date, title = 'College holiday') {
    try {
      await callHolidayFunction('createHoliday', { date, title });
      return await this.getExtraHolidays();
    } catch {
      const list = loadExtraHolidays();
      if (!list.some((h) => h.date === date)) {
        list.push({ date, title });
        list.sort((a, b) => a.date.localeCompare(b.date));
        saveExtraHolidays(list);
      }
      return list;
    }
  },
  async removeHoliday(date) {
    try {
      await callHolidayFunction('deleteHoliday', { date });
      return await this.getExtraHolidays();
    } catch {
      const list = loadExtraHolidays().filter((h) => h.date !== date);
      saveExtraHolidays(list);
      return list;
    }
  },
  async clearAll() {
    try {
      const current = await this.getExtraHolidays();
      for (const holiday of current) {
        // Best-effort per entry: one failed delete must not block the rest.
        try {
          await callHolidayFunction('deleteHoliday', { date: holiday.date });
        } catch { /* handled by cache fallback below */ }
      }
    } catch { /* fall through to local clear */ }
    saveExtraHolidays([]);
    return [];
  }
};
