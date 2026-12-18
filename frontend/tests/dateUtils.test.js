import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isRealDateKey,
  classifyDayOff,
  isDayOff,
  isSaturdayOff,
  parseDDMMYYYY,
  formatDDMMYYYY,
  yearFromCanonicalDate,
  joiningDateDisplay,
  isSunday
} from '../src/utils/dateUtils.js';

describe('isRealDateKey', () => {
  it('accepts canonical YYYY-MM-DD keys', () => {
    assert.equal(isRealDateKey('2026-01-15'), true);
    assert.equal(isRealDateKey('2024-02-29'), true);
  });
  it('rejects malformed or impossible dates', () => {
    assert.equal(isRealDateKey('2026-1-5'), false);
    assert.equal(isRealDateKey('2026-02-30'), false);
    assert.equal(isRealDateKey('not-a-date'), false);
    assert.equal(isRealDateKey(''), false);
    assert.equal(isRealDateKey(null), false);
  });
});

describe('isSunday / 1st and 3rd Saturday', () => {
  it('identifies Sundays', () => {
    assert.equal(isSunday('2026-01-04'), true); // a Sunday
    assert.equal(isSunday('2026-01-05'), false); // a Monday
  });
  it('marks the 1st and 3rd Saturday of every month as off days', () => {
    assert.equal(isSaturdayOff('2026-01-03'), true); // 1st Saturday
    assert.equal(isSaturdayOff('2026-01-17'), true); // 3rd Saturday
    assert.equal(isSaturdayOff('2026-01-10'), false); // 2nd Saturday
    assert.equal(isSaturdayOff('2026-01-24'), false); // 4th Saturday
  });
});

describe('classifyDayOff', () => {
  it('classifies Sundays as red off days', () => {
    const info = classifyDayOff('2026-01-04');
    assert.equal(info.isOff, true);
    assert.equal(info.kind, 'sunday');
    assert.equal(info.color, 'red');
  });
  it('classifies 1st/3rd Saturdays as yellow off days', () => {
    const first = classifyDayOff('2026-01-03');
    assert.equal(first.isOff, true);
    assert.equal(first.kind, 'saturday-off');
    assert.equal(first.color, 'yellow');
    const third = classifyDayOff('2026-01-17');
    assert.equal(third.isOff, true);
    assert.equal(third.color, 'yellow');
  });
  it('treats other Saturdays as normal days', () => {
    const info = classifyDayOff('2026-01-10');
    assert.equal(info.isOff, false);
  });
  it('classifies bank holidays as red off days', () => {
    const info = classifyDayOff('2026-01-15', {
      bankHolidays: [{ date: '2026-01-15', title: 'Sample Bank Holiday' }]
    });
    assert.equal(info.isOff, true);
    assert.equal(info.kind, 'bank-holiday');
    assert.equal(info.color, 'red');
  });
  it('classifies manual college holidays as yellow off days', () => {
    const info = classifyDayOff('2026-12-25', {
      collegeHolidays: [{ date: '2026-12-25', title: 'College closed' }]
    });
    assert.equal(info.isOff, true);
    assert.equal(info.kind, 'college-holiday');
    assert.equal(info.color, 'yellow');
  });
  it('applies priority: Sunday wins over bank holiday and college holiday', () => {
    // 2026-01-04 is a Sunday; it is also listed as a bank holiday and a
    // college holiday. Sunday must win.
    const info = classifyDayOff('2026-01-04', {
      bankHolidays: [{ date: '2026-01-04', title: 'Bank' }],
      collegeHolidays: [{ date: '2026-01-04', title: 'College' }]
    });
    assert.equal(info.kind, 'sunday');
  });
  it('applies priority: bank holiday wins over college holiday and 1st Saturday', () => {
    // 2026-01-03 is the 1st Saturday of January 2026.
    const info = classifyDayOff('2026-01-03', {
      bankHolidays: [{ date: '2026-01-03', title: 'Bank' }],
      collegeHolidays: [{ date: '2026-01-03', title: 'College' }]
    });
    assert.equal(info.kind, 'bank-holiday');
    assert.equal(info.color, 'red');
  });
  it('applies priority: college holiday wins over 1st Saturday', () => {
    const info = classifyDayOff('2026-01-03', {
      collegeHolidays: [{ date: '2026-01-03', title: 'College' }]
    });
    assert.equal(info.kind, 'college-holiday');
    assert.equal(info.isOff, true);
  });
  it('isDayOff mirrors classifyDayOff', () => {
    assert.equal(isDayOff('2026-01-04'), true);
    assert.equal(isDayOff('2026-01-10'), false);
  });
});

describe('teacher joining date helpers', () => {
  it('parses DD-MM-YYYY into the canonical YYYY-MM-DD storage form', () => {
    assert.equal(parseDDMMYYYY('15-07-2022'), '2022-07-15');
    assert.equal(parseDDMMYYYY('29-02-2024'), '2024-02-29');
  });
  it('rejects invalid DD-MM-YYYY values', () => {
    assert.equal(parseDDMMYYYY('31-02-2022'), null);
    assert.equal(parseDDMMYYYY('29-02-2023'), null);
    assert.equal(parseDDMMYYYY('15-7-2022'), null);
    assert.equal(parseDDMMYYYY('2022-07-15'), null);
    assert.equal(parseDDMMYYYY(''), null);
  });
  it('formats canonical dates back to DD-MM-YYYY', () => {
    assert.equal(formatDDMMYYYY('2022-07-15'), '15-07-2022');
    assert.equal(formatDDMMYYYY('bogus'), '');
  });
  it('derives the joining year from a canonical date', () => {
    assert.equal(yearFromCanonicalDate('2022-07-15'), 2022);
    assert.equal(yearFromCanonicalDate('bogus'), null);
  });
  it('displays the joining date as DD-MM-YYYY', () => {
    assert.equal(joiningDateDisplay({ joiningDate: '2022-07-15' }), '15-07-2022');
    // Legacy records with only a joining year fall back to 01-01-<year>.
    assert.equal(joiningDateDisplay({ joiningYear: 2022 }), '01-01-2022');
    assert.equal(joiningDateDisplay({}), '');
  });
});
