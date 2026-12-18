import { createContext, useContext, useCallback, useEffect, useMemo, useState } from 'react';
import { holidayService, loadExtraHolidays, getBankHolidays } from '../services/holidayService';
import { classifyDayOff } from '../utils/dateUtils';

const HolidayContext = createContext(null);

export const HolidayProvider = ({ children }) => {
  const [extraHolidays, setExtraHolidays] = useState(() => loadExtraHolidays());
  const [bankHolidays, setBankHolidays] = useState([]);

  useEffect(() => {
    holidayService.getExtraHolidays().then(setExtraHolidays);
    getBankHolidays().then(setBankHolidays);
  }, []);

  const addHoliday = useCallback(async (date, title = 'College holiday') => {
    const list = await holidayService.addHoliday(date, title);
    setExtraHolidays(list);
    return list;
  }, []);

  const removeHoliday = useCallback(async (date) => {
    const list = await holidayService.removeHoliday(date);
    setExtraHolidays(list);
    return list;
  }, []);

  const clearAll = useCallback(async () => {
    const list = await holidayService.clearAll();
    setExtraHolidays(list);
    return list;
  }, []);

  const isExtra = useCallback(
    (key) => extraHolidays.some((h) => h.date === key),
    [extraHolidays]
  );

  // One winning classification per date (Sunday > Bank > College >
  // 1st/3rd Saturday), shared by calendars and attendance calculations.
  const holidayInfo = useCallback(
    (key) => classifyDayOff(key, { collegeHolidays: extraHolidays, bankHolidays }),
    [extraHolidays, bankHolidays]
  );

  const isHoliday = useCallback(
    (key) => {
      const kind = holidayInfo(key).kind;
      return kind === 'college-holiday' || kind === 'bank-holiday' || kind === 'saturday-off';
    },
    [holidayInfo]
  );

  const isOffDay = useCallback((key) => holidayInfo(key).isOff, [holidayInfo]);

  const holidayTitle = useCallback((key) => holidayInfo(key).title, [holidayInfo]);

  // Manual + bank entries merged (de-duplicated by date) for passing into
  // attendance/report services, which recognise any listed date as off.
  const allHolidays = useMemo(() => {
    const byDate = new Map();
    for (const h of extraHolidays) {
      if (h?.date) byDate.set(h.date, { date: h.date, title: h.title || 'College holiday' });
    }
    for (const h of bankHolidays) {
      if (h?.date && !byDate.has(h.date)) {
        byDate.set(h.date, { date: h.date, title: h.title || 'Bank holiday' });
      }
    }
    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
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
