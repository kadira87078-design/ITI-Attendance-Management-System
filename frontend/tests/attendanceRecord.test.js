import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  attendanceStatusLabel,
  clockTimeLabel,
  normalizeAttendanceRecord,
  normalizeClockTime,
  summarizeDayTimes,
  toStudentAttendanceRows
} from '../src/services/attendanceRecord.js';

const syncRecord = (overrides = {}) => ({
  id: 'demoStuA0001_2026-12-04_GENERAL',
  studentUid: 'demoStu0001',
  studentName: 'Aarav Sharma',
  date: '2026-12-04',
  status: 'PRESENT',
  subjectId: null,
  checkInTime: '09:01:30',
  checkOutTime: '17:05:00',
  rollNumber: 'ITI2024001',
  tradeId: 'RACS',
  batchId: 'BATCH-1',
  source: 'MACHINE',
  ingestion: 'EXCEL_SYNC',
  ...overrides
});

describe('normalizeClockTime / clockTimeLabel', () => {
  it('keeps canonical HH:MM:SS and pads HH:MM', () => {
    assert.equal(normalizeClockTime('09:01:30'), '09:01:30');
    assert.equal(normalizeClockTime('09:01'), '09:01:00');
    assert.equal(normalizeClockTime('9:05'), '09:05:00');
    assert.equal(clockTimeLabel('16:45:00'), '16:45:00');
  });

  it('reads ISO date-times, Dates and Timestamp-like values', () => {
    assert.equal(normalizeClockTime('2026-12-04T09:01:30.000Z'), '09:01:30');
    assert.equal(normalizeClockTime(new Date(2026, 11, 4, 9, 1, 30)), '09:01:30');
    assert.equal(
      normalizeClockTime({ toDate: () => new Date(2026, 11, 4, 17, 5, 0) }),
      '17:05:00'
    );
  });

  it('shows a missing check-out safely instead of inventing a value', () => {
    assert.equal(normalizeClockTime(null), null);
    assert.equal(normalizeClockTime(''), null);
    assert.equal(clockTimeLabel(null), '—');
    assert.equal(clockTimeLabel(undefined), '—');
  });

  it('rejects invalid times', () => {
    assert.equal(normalizeClockTime('25:00'), null);
    assert.equal(normalizeClockTime('09:99'), null);
    assert.equal(normalizeClockTime('morning'), null);
    assert.equal(normalizeClockTime(570), null);
  });
});

describe('normalizeAttendanceRecord', () => {
  it('keeps student name, date and both times from a sync record', () => {
    const row = normalizeAttendanceRecord(syncRecord());
    assert.equal(row.studentName, 'Aarav Sharma');
    assert.equal(row.date, '2026-12-04');
    assert.equal(row.inTime, '09:01:30');
    assert.equal(row.outTime, '17:05:00');
    assert.equal(row.inLabel, '09:01:30');
    assert.equal(row.outLabel, '17:05:00');
    assert.equal(row.status, 'Present');
    assert.equal(row.backendStatus, 'PRESENT');
    assert.equal(row.rollNumber, 'ITI2024001');
    assert.equal(row.tradeId, 'RACS');
    assert.equal('batchId' in row, false);
  });

  it('preserves a null check-out as an em dash label', () => {
    const row = normalizeAttendanceRecord(
      syncRecord({ checkInTime: '09:00:00', checkOutTime: null })
    );
    assert.equal(row.inTime, '09:00:00');
    assert.equal(row.outTime, null);
    assert.equal(row.outLabel, '—');
  });

  it('maps backend statuses for display', () => {
    assert.equal(attendanceStatusLabel('ABSENT'), 'Absent');
    assert.equal(attendanceStatusLabel('LATE'), 'Late');
    assert.equal(attendanceStatusLabel('HALF_DAY'), 'Half Day');
    assert.equal(attendanceStatusLabel(''), 'No record');
  });
});

describe('summarizeDayTimes', () => {
  it('uses earliest in and latest out across subject records', () => {
    const times = summarizeDayTimes([
      { checkInTime: '09:05:00', checkOutTime: '12:00:00' },
      { checkInTime: '09:01:30', checkOutTime: '17:05:00' },
      { checkInTime: null, checkOutTime: null }
    ]);
    assert.equal(times.inTime, '09:01:30');
    assert.equal(times.outTime, '17:05:00');
  });

  it('returns safe labels when a day has no times', () => {
    const times = summarizeDayTimes([{ checkInTime: null, checkOutTime: null }]);
    assert.equal(times.inTime, null);
    assert.equal(times.outTime, null);
    assert.equal(times.inLabel, '—');
    assert.equal(times.outLabel, '—');
    assert.deepEqual(summarizeDayTimes([]), {
      inTime: null,
      outTime: null,
      inLabel: '—',
      outLabel: '—'
    });
  });
});

describe('toStudentAttendanceRows', () => {
  it("only returns the requested student's rows, newest first", () => {
    const rows = toStudentAttendanceRows(
      [
        syncRecord({ id: 'b1', studentUid: 'otherStudent', date: '2026-12-09' }),
        syncRecord({ id: 'a1', date: '2026-12-04' }),
        syncRecord({ id: 'a2', date: '2026-12-08', checkOutTime: null })
      ],
      { studentUid: 'demoStu0001' }
    );
    assert.deepEqual(
      rows.map((r) => r.date),
      ['2026-12-08', '2026-12-04']
    );
    assert.ok(rows.every((r) => r.studentUid === 'demoStu0001'));
    assert.equal(rows[0].outLabel, '—');
  });

  it('falls back to the profile name when a record has no studentName', () => {
    const rows = toStudentAttendanceRows(
      [syncRecord({ studentName: '' })],
      { studentUid: 'demoStu0001', fallbackName: 'Aarav Sharma (profile)' }
    );
    assert.equal(rows[0].studentName, 'Aarav Sharma (profile)');
  });

  it('applies the limit after sorting', () => {
    const rows = toStudentAttendanceRows(
      [
        syncRecord({ id: 'a1', date: '2026-12-01' }),
        syncRecord({ id: 'a2', date: '2026-12-03' }),
        syncRecord({ id: 'a3', date: '2026-12-02' })
      ],
      { studentUid: 'demoStu0001', limit: 2 }
    );
    assert.deepEqual(
      rows.map((r) => r.date),
      ['2026-12-03', '2026-12-02']
    );
  });
});
