// Extra holidays are shared via Firestore `Holidays/{YYYY-MM-DD_NAME}`
// (approved schema). Writes go through trusted-backend callables
// (createHoliday/deleteHoliday); reads use the Client SDK (rules: active
// users read, scoped by the caller's trade for TRADE holidays). The
// sessionStorage cache below is only an initial/offline fallback shape
// ({date, title}) — Firestore is authoritative when reachable.
import { todayKey, addDays, isRealDateKey } from '../utils/dateUtils.js';
// Firebase imports are lazy (dynamic, inside methods) so this module stays
// importable in plain Node unit tests (bank-holiday helpers are pure).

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
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    /* fall through */
  }
  // Firestore (via listHolidays) is authoritative; never invent holidays
  // when the cache is empty.
  return [];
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
    const dateKey = String(entry.date || '').trim();
    if (!isRealDateKey(dateKey) || byDate.has(dateKey)) continue;
    if (
      Array.isArray(entry.types) &&
      entry.types.length > 0 &&
      !entry.types.some((t) => String(t).toLowerCase() === 'public')
    ) {
      continue;
    }
    const counties = countyCodes(entry);
    if (counties.length > 0 && (!code || !counties.includes(code))) continue;
    byDate.set(dateKey, {
      date: dateKey,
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

const mapFirestoreHoliday = (docSnap) => {
  const d = docSnap.data() || {};
  return {
    id: docSnap.id,
    date: d.date || '',
    title: d.name || 'College holiday',
    name: d.name || 'College holiday',
    description: d.description || '',
    scope: d.scope || 'GLOBAL',
    tradeIds: Array.isArray(d.tradeIds) ? d.tradeIds : [],
  };
};

const visibleToCaller = (h, profile) => {
  if (!h.scope || h.scope === 'GLOBAL' || !h.tradeIds?.length) return true;
  if (!profile) return true; // backend listHolidays enforces scoping; direct read is role-gated by rules
  if (['admin', 'principal'].includes(profile.role)) return true;
  const myTrade = String(profile.tradeId || '').toUpperCase();
  return !!myTrade && h.tradeIds.map((t) => String(t).toUpperCase()).includes(myTrade);
};

export const holidayService = {
  async getExtraHolidays() {
    try {
      const { callFunction } = await import('./api.js');
      // Backend-scoped listing (trade holidays filtered server-side from the
      // caller's trusted profile). Direct SDK list reads are admin/principal
      // only under the hardened rules.
      const data = await callFunction('listHolidays', {});
      const list = (data.holidays || []).map((h) => ({
        id: h.id, date: h.date || '', title: h.name || 'College holiday', name: h.name || 'College holiday',
        description: h.description || '', scope: h.scope || 'GLOBAL', tradeIds: h.tradeIds || [],
      })).filter((h) => h.date);
      list.sort((a, b) => a.date.localeCompare(b.date));
      saveExtraHolidays(
        list.map(({ date, title, scope, tradeIds }) => ({
          date: date,
          title: title,
          scope: scope || 'GLOBAL',
          tradeIds: Array.isArray(tradeIds) ? tradeIds : []
        }))
      );
      return list;
    } catch {
      try {
        const [{ collection, getDocs }, { db }, { getCachedProfile }] = await Promise.all([
          import('firebase/firestore'), import('../firebase/client.js'), import('../firebase/session.js'),
        ]);
        const profile = getCachedProfile();
        const snap = await getDocs(collection(db, 'Holidays'));
        const list = snap.docs.map(mapFirestoreHoliday).filter((h) => h.date && visibleToCaller(h, profile));
        list.sort((a, b) => a.date.localeCompare(b.date));
        return list;
      } catch {
        return loadExtraHolidays();
      }
    }
  },
  async addHoliday(dateKey, title = 'College holiday', scope = 'GLOBAL', tradeIds = []) {
    const { callFunction } = await import('./api.js');
    await callFunction('createHoliday', {
      name: title,
      date: dateKey,
      description: title,
      scope: String(scope || 'GLOBAL').toUpperCase(),
      tradeIds: (tradeIds || []).map((t) => String(t || '').trim().toUpperCase()).filter(Boolean),
    });
    return this.getExtraHolidays();
  },
  async removeHoliday(dateKey, holidayId = null) {
    const { callFunction } = await import('./api.js');
    const current = await this.getExtraHolidays();
    const targets = holidayId
      ? current.filter((h) => h.id === holidayId)
      : current.filter((h) => h.date === dateKey && h.id);
    await Promise.all(targets.map((h) => callFunction('deleteHoliday', { holidayId: h.id })));
    if (!targets.length && !holidayId) {
      saveExtraHolidays(loadExtraHolidays().filter((h) => h.date !== dateKey));
    }
    return this.getExtraHolidays();
  },
  async clearAll() {
    const { callFunction } = await import('./api.js');
    const list = await this.getExtraHolidays();
    await Promise.all(list.filter((h) => h.id).map((h) => callFunction('deleteHoliday', { holidayId: h.id })));
    saveExtraHolidays([]);
    return this.getExtraHolidays();
  }
};
