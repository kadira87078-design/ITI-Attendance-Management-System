import { createContext, useContext, useCallback, useEffect, useState } from 'react';
import { holidayService, loadExtraHolidays } from '../services/holidayService';
import { isFixedHoliday, isSunday } from '../utils/dateUtils';

const HolidayContext = createContext(null);

export const HolidayProvider = ({ children }) => {
  const [extraHolidays, setExtraHolidays] = useState(() => loadExtraHolidays());

  useEffect(() => {
    holidayService.getExtraHolidays().then(setExtraHolidays);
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

  const isHoliday = useCallback((key) => isFixedHoliday(key) || isExtra(key), [isExtra]);

  const isOffDay = useCallback((key) => isHoliday(key) || isSunday(key), [isHoliday]);

  const holidayTitle = useCallback(
    (key) => {
      const found = extraHolidays.find((h) => h.date === key);
      if (found) return found.title;
      if (isFixedHoliday(key)) return 'Fixed holiday (Saturday)';
      if (isSunday(key)) return 'Weekly off (Sunday)';
      return '';
    },
    [extraHolidays]
  );

  return (
    <HolidayContext.Provider
      value={{ extraHolidays, addHoliday, removeHoliday, clearAll, isHoliday, isExtra, isOffDay, holidayTitle }}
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
