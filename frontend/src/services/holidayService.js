// TODO(firebase): replace with Firestore `holidays` collection.
import { todayKey, addDays } from '../utils/dateUtils';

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

export const holidayService = {
  async getExtraHolidays() {
    return loadExtraHolidays();
  },
  async addHoliday(date, title = 'College holiday') {
    const list = loadExtraHolidays();
    if (!list.some((h) => h.date === date)) {
      list.push({ date, title });
      list.sort((a, b) => a.date.localeCompare(b.date));
      saveExtraHolidays(list);
    }
    return list;
  },
  async removeHoliday(date) {
    const list = loadExtraHolidays().filter((h) => h.date !== date);
    saveExtraHolidays(list);
    return list;
  },
  async clearAll() {
    saveExtraHolidays([]);
    return [];
  }
};
