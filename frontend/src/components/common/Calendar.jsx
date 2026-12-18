import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  addMonths,
  dateKey,
  eachDayOfMonth,
  isFutureDate,
  isFutureMonth,
  isSunday,
  monthKey,
  monthLabel,
  parseKey,
  todayKey
} from '../../utils/dateUtils';

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const Calendar = ({
  monthRef,
  selected,
  onSelect,
  onMonthChange,
  getDayClass,
  isHoliday,
  holidayInfo,
  showLegend = true,
  daySummary
}) => {
  const today = todayKey();
  const monthDays = eachDayOfMonth(monthRef);
  const firstDow = (parseKey(monthDays[0]).getDay() + 6) % 7; // Monday-first offset
  const blanks = Array.from({ length: firstDow }, (_, i) => i);
  const canNext = !isFutureMonth(addMonths(monthRef, 1));

  return (
    <div>
      <div className="cal-head">
        <button
          type="button"
          className="icon-btn"
          aria-label="Previous month"
          onClick={() => onMonthChange?.(addMonths(monthRef, -1))}
        >
          <ChevronLeft size={17} />
        </button>
        <div className="cal-title">{monthLabel(monthRef)}</div>
        <button
          type="button"
          className="icon-btn"
          aria-label="Next month"
          disabled={!canNext}
          onClick={() => canNext && onMonthChange?.(addMonths(monthRef, 1))}
          style={!canNext ? { opacity: 0.4, cursor: 'not-allowed' } : undefined}
        >
          <ChevronRight size={17} />
        </button>
      </div>
      <div className="cal-grid">
        {DOW.map((d, i) => (
          <div key={d} className={`cal-dow${i === 6 ? ' sun' : ''}`}>
            {d}
          </div>
        ))}
        {blanks.map((b) => (
          <div key={`b${b}`} className="cal-day empty" aria-hidden="true" />
        ))}
        {monthDays.map((day) => {
          const future = isFutureDate(day);
          const info = holidayInfo ? holidayInfo(day) : null;
          const sun = info ? info.kind === 'sunday' : isSunday(day);
          const bank = info ? info.kind === 'bank-holiday' : false;
          const hol = info
            ? info.kind === 'college-holiday' || info.kind === 'saturday-off'
            : isHoliday
              ? isHoliday(day)
              : false;
          const extraClass = getDayClass ? getDayClass(day) : '';
          const classes = [
            'cal-day',
            sun ? 'sun' : '',
            bank ? 'bank-holiday' : '',
            hol ? 'holiday' : '',
            day === today ? 'today' : '',
            selected === day ? 'selected' : '',
            extraClass
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <button
              key={day}
              type="button"
              className={classes}
              disabled={future}
              onClick={() => onSelect?.(day)}
              aria-label={day}
              aria-pressed={selected === day}
            >
              {parseKey(day).getDate()}
            </button>
          );
        })}
      </div>
      {showLegend && (
        <div className="cal-legend">
          <span>
            <i className="lg-dot" style={{ background: 'var(--blue)' }} /> Today
          </span>
          <span>
            <i className="lg-dot" style={{ background: '#fef9c3', border: '1px solid #eab308' }} /> Holiday
          </span>
          <span>
            <i className="lg-dot" style={{ background: '#fdecec', border: '1px solid #f3b3b3' }} /> Bank holiday
          </span>
          <span>
            <i className="lg-dot" style={{ background: '#dde8fd' }} /> Selected
          </span>
          <span style={{ color: '#d32f2f', fontWeight: 700 }}>Sunday</span>
        </div>
      )}
      {daySummary}
    </div>
  );
};

export { dateKey, monthKey };
