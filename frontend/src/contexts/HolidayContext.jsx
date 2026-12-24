import { createContext, useContext, useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../app/providers/AuthProvider';
import { holidayService, loadExtraHolidays, getBankHolidays } from '../services/holidayService';
import { classifyDayOff } from '../utils/dateUtils';
import {
  applicableHolidaysFor,
  holidayScopeOf,
  holidayTradeIds
} from '../utils/attendanceMath';

const HolidayContext = createContext(null);

export const HolidayProvider = ({ children }) => {
  const { user } = useAuth();
  const [extraHolidays, setExtraHolidays] = useState(() => loadExtraHolidays());
  const [bankHolidays, setBankHolidays] = useState([]);

  // The signed-in user's own trade scopes TRADE holidays for their calendar
  // and day-level checks. ADMIN/PRINCIPAL have no personal trade, so only
  // GLOBAL holidays are off days for them at institute level.
  const myTradeId = user?.tradeId || (Array.isArray(user?.trades) ? user.trades[0] : '') || '';

  useEffect(() => {
    holidayService.getExtraHolidays().then(setExtraHolidays);
    getBankHolidays().then(setBankHolidays);
  }, []);

  const addHoliday = useCallback(async (dateKey, title = 'College holiday', scope = 'GLOBAL', tradeIds = []) => {
    const list = await holidayService.addHoliday(dateKey, title, scope, tradeIds);
    setExtraHolidays(list);
    return list;
  }, []);

  const removeHoliday = useCallback(async (dateKey, holidayId = null) => {
    const list = await holidayService.removeHoliday(dateKey, holidayId);
    setExtraHolidays(list);
    return list;
  }, []);

  const clearAll = useCallback(async () => {
    const list = await holidayService.clearAll();
    setExtraHolidays(list);
    return list;
  }, []);

  const isExtra = useCallback(
    (key, tradeId = myTradeId) =>
      applicableHolidaysFor(extraHolidays, tradeId).some((h) => h.date === key),
    [extraHolidays, myTradeId]
  );

  // One winning classification per date (Sunday > Bank > College >
  // 1st/3rd Saturday), shared by calendars and attendance calculations.
  // `tradeId` defaults to the signed-in user's trade; callers viewing another
  // student/trade can pass that trade explicitly.
  const holidayInfo = useCallback(
    (key, tradeId = myTradeId) =>
      classifyDayOff(key, {
        collegeHolidays: applicableHolidaysFor(extraHolidays, tradeId),
        bankHolidays
      }),
    [extraHolidays, bankHolidays, myTradeId]
  );

  const isHoliday = useCallback(
    (key, tradeId = myTradeId) => {
      const kind = holidayInfo(key, tradeId).kind;
      return kind === 'college-holiday' || kind === 'bank-holiday' || kind === 'saturday-off';
    },
    [holidayInfo, myTradeId]
  );

  const isOffDay = useCallback(
    (key, tradeId = myTradeId) => holidayInfo(key, tradeId).isOff,
    [holidayInfo, myTradeId]
  );

  const holidayTitle = useCallback(
    (key, tradeId = myTradeId) => holidayInfo(key, tradeId).title,
    [holidayInfo, myTradeId]
  );

  // Manual + bank entries merged (de-duplicated by date, scopes preserved) for
  // passing into attendance/report services. If a date carries both GLOBAL
  // and TRADE declarations, the GLOBAL declaration makes it an off day for
  // everyone; multiple TRADE declarations have their tradeId sets unioned.
  const allHolidays = useMemo(() => {
    try {
      const byDate = new Map();
      const add = (entry) => {
        if (!entry || !entry.date) return;
        const existing = byDate.get(entry.date);
        if (!existing) {
          byDate.set(entry.date, entry);
          return;
        }
        const existingGlobal = holidayScopeOf(existing) !== 'TRADE';
        const entryGlobal = holidayScopeOf(entry) !== 'TRADE';
        if (entryGlobal && !existingGlobal) {
          byDate.set(entry.date, { ...entry, title: entry.title || existing.title });
        } else if (!existingGlobal && !entryGlobal) {
          byDate.set(entry.date, {
            ...existing,
            tradeIds: [...new Set([...holidayTradeIds(existing), ...holidayTradeIds(entry)])]
          });
        }
      };
      // Filter out entries without a date property to prevent "date is not defined" errors
      const safeExtraHolidays = (extraHolidays || []).filter((h) => h && h.date);
      const safeBankHolidays = (bankHolidays || []).filter((h) => h && h.date);
      for (const h of safeExtraHolidays) {
        add({
          date: h.date,
          title: h.title || h.name || 'College holiday',
          scope: h.scope || 'GLOBAL',
          tradeIds: Array.isArray(h.tradeIds) ? h.tradeIds : []
        });
      }
      for (const h of safeBankHolidays) {
        add({
          date: h.date,
          title: h.title || 'Bank holiday',
          scope: 'GLOBAL',
          tradeIds: []
        });
      }
      return [...byDate.values()].sort((a, b) => {
        if (!a || !a.date || !b || !b.date) return 0;
        return a.date.localeCompare(b.date);
      });
    } catch (err) {
      console.error('Error computing allHolidays:', err);
      return [];
    }
  }, [extraHolidays, bankHolidays]);

  return (
    <HolidayContext.Provider
      value={{
        extraHolidays,
        bankHolidays,
        allHolidays,
        addHoliday,
        removeHoliday,
        clearAll,
        isHoliday,
        isExtra,
        isOffDay,
        holidayTitle,
        holidayInfo
      }}
    >
      {children}
    </HolidayContext.Provider>
  );
};

export const useHolidays = () => {
  const ctx = useContext(HolidayContext);
  if (!ctx) throw new Error('useHolidays must be used within HolidayProvider');
  return ctx;
};
