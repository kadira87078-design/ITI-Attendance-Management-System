import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  aggregateDayStatus,
  applicableHolidaysFor,
  attendancePercent,
  elapsedMonthDays,
  isHolidayApplicable,
  isOffDayFor,
  presentDayEquivalent,
  workingDaysForTrade
} from '../src/utils/attendanceMath.js';

describe('holiday scope rules', () => {
  const globalHoliday = {
    date: '2026-12-15',
    title: 'Institute Foundation Day',
    scope: 'GLOBAL',
    tradeIds: []
  };
  const ppHoliday = {
    date: '2026-12-16',
    title: 'PP maintenance',
    scope: 'TRADE',
    tradeIds: ['PP']
  };

  it('GLOBAL holidays apply to every trade', () => {
    assert.equal(isHolidayApplicable(globalHoliday, 'PP'), true);
    assert.equal(isHolidayApplicable(globalHoliday, 'TEST3661'), true);
    assert.equal(isHolidayApplicable(globalHoliday, ''), true);
  });

  it('TRADE holidays apply only to listed trades (case-insensitive)', () => {
    assert.equal(isHolidayApplicable(ppHoliday, 'PP'), true);
    assert.equal(isHolidayApplicable(ppHoliday, 'pp'), true);
    assert.equal(isHolidayApplicable(ppHoliday, 'TEST3661'), false);
    assert.equal(isHolidayApplicable(ppHoliday, ''), false);
  });

  it('legacy string holidays and TRADE holidays without tradeIds behave as GLOBAL', () => {
    assert.equal(isHolidayApplicable('2026-12-15', 'PP'), true);
    assert.equal(
      isHolidayApplicable({ date: '2026-12-16', scope: 'TRADE', tradeIds: [] }, 'FITS'),
      true
    );
  });

  it('filters the applicable holiday list per trade', () => {
    const all = [globalHoliday, ppHoliday];
    assert.deepEqual(
      applicableHolidaysFor(all, 'PP').map((h) => h.date),
      ['2026-12-15', '2026-12-16']
    );
    assert.deepEqual(
      applicableHolidaysFor(all, 'TEST3661').map((h) => h.date),
      ['2026-12-15']
    );
  });
});

describe('applicable working days', () => {
  const days = [
    '2026-12-01', // Tue
    '2026-12-05', // 1st Saturday (off)
    '2026-12-06', // Sunday (off)
    '2026-12-13', // Sunday (off)
    '2026-12-15', // Tue, GLOBAL holiday
    '2026-12-16', // Wed, TRADE holiday for PP
    '2026-12-19', // 3rd Saturday (off)
    '2026-12-20', // Sunday (off)
    '2026-12-21', // Mon, working
    '2026-12-22', // Tue, working
    '2026-12-23'  // Wed, working
  ];
  const holidays = [
    { date: '2026-12-15', title: 'Global', scope: 'GLOBAL', tradeIds: [] },
    { date: '2026-12-16', title: 'PP only', scope: 'TRADE', tradeIds: ['PP'] }
  ];

  it('subtracts GLOBAL and matching TRADE holidays for a PP student', () => {
    assert.deepEqual(workingDaysForTrade(days, holidays, [], 'PP'), [
      '2026-12-01',
      '2026-12-21',
      '2026-12-22',
      '2026-12-23'
    ]);
  });

  it('subtracts only GLOBAL holidays for a student of another trade', () => {
    assert.deepEqual(workingDaysForTrade(days, holidays, [], 'TEST3661'), [
      '2026-12-01',
      '2026-12-16',
      '2026-12-21',
      '2026-12-22',
      '2026-12-23'
    ]);
  });

  it('never double-subtracts a holiday that lands on an automatic off day', () => {
    const onSunday = [
      { date: '2026-12-06', title: 'Declared on Sunday', scope: 'GLOBAL', tradeIds: [] }
    ];
    assert.equal(isOffDayFor('2026-12-06', onSunday, [], 'PP'), true);
    assert.equal(workingDaysForTrade(['2026-12-06'], onSunday, [], 'PP').length, 0);
  });

  it('bank holidays are off days for every trade', () => {
    const bank = [{ date: '2026-12-14', title: 'Bank holiday' }];
    assert.equal(isOffDayFor('2026-12-14', [], bank, 'PP'), true);
    assert.equal(isOffDayFor('2026-12-14', [], bank, 'FITS'), true);
  });

  it('elapsedMonthDays excludes future days in the current month and future months', () => {
    const current = elapsedMonthDays('2026-12-01', '2026-12-23');
    assert.equal(current.length, 23);
    assert.equal(current.at(-1), '2026-12-23');

    const past = elapsedMonthDays('2026-11-10', '2026-12-23');
    assert.equal(past.length, 30);

    assert.deepEqual(elapsedMonthDays('2027-01-10', '2026-12-23'), []);
  });
});

describe('attendance percentage formula', () => {
  it('credits Present as 1, Half Day as 0.5, and Late/Absent as 0', () => {
    assert.equal(presentDayEquivalent({ present: 10, late: 4, halfDay: 2, absent: 3 }), 11);
    assert.equal(presentDayEquivalent({}), 0);
  });

  it('computes Present Days / Applicable Working Days * 100 rounded to one decimal', () => {
    // 18 scheduled elapsed days - 3 applicable holidays = 15.
    // 10 Present + 2 Half Days = 11 Present Days -> 73.333... -> 73.3.
    assert.equal(attendancePercent(11, 15), 73.3);
    // Half-up rounding matches Python reports (6.25 -> 6.3).
    assert.equal(attendancePercent(1, 16), 6.3);
    assert.equal(attendancePercent(2.5, 72), 3.5);
  });

  it('never divides by zero or returns NaN/Infinity', () => {
    assert.equal(attendancePercent(0, 0), 0);
    assert.equal(attendancePercent(5, 0), 0);
    assert.equal(attendancePercent(5, -1), 0);
    assert.equal(attendancePercent(NaN, 10), 0);
    assert.equal(attendancePercent(5, NaN), 0);
  });
});

describe('duplicate record aggregation', () => {
  it('reduces multiple records for one student-day to a single status', () => {
    assert.equal(aggregateDayStatus(['Absent', 'Half Day']), 'Half Day');
    assert.equal(aggregateDayStatus(['Absent', 'Late', 'Present']), 'Present');
    assert.equal(aggregateDayStatus(['Late', 'Half Day']), 'Late');
    assert.equal(aggregateDayStatus([]), null);
  });
});
