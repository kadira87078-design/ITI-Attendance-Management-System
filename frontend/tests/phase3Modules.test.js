import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8').replace(/\r\n/g, '\n');

describe('Phase 3 declared holidays are Firestore-backed', () => {
  it('holidayService reads/writes via backend callables with cache fallback', () => {
    const src = read('src/services/holidayService.js');
    assert.ok(src.includes("callHolidayFunction('listHolidays', {})"));
    assert.ok(src.includes("callHolidayFunction('createHoliday', { date, title })"));
    assert.ok(src.includes("callHolidayFunction('deleteHoliday', { date })"));
    // Session cache remains only as initial-render/offline fallback.
    assert.ok(src.includes('return loadExtraHolidays();'));
    assert.ok(src.includes('saveExtraHolidays(list)'));
  });

  it('HolidaysPage no longer claims declarations are browser-local', () => {
    const src = read('src/features/shared/holidays/HolidaysPage.jsx');
    assert.ok(!src.includes('stored only in this browser'));
    assert.ok(src.includes('saved to Firestore'));
  });
});

describe('Phase 3 teacher attendance marking', () => {
  it('frontend permissions grant attendance.create to admin + teacher only', () => {
    const src = read('src/constants/permissions.js');
    assert.ok(src.includes("'attendance.create',\n  'profile.edit'\n];\n\nexport const PERMISSIONS"));
    const teacherBlock = src.slice(src.indexOf('teacher: ['));
    assert.ok(teacherBlock.includes("'attendance.create'"));
    const studentBlock = src.slice(src.indexOf('student: ['));
    assert.ok(!studentBlock.includes("'attendance.create'"));
  });

  it('attendanceService.markAttendance posts processAttendance records', () => {
    const src = read('src/services/attendanceService.js');
    assert.ok(src.includes('async markAttendance(date, records = [])'));
    assert.ok(src.includes("callFunction('processAttendance', { records: payload })"));
    assert.ok(src.includes('studentUid: r.studentUid || r.uid'));
  });

  it('StudentsPage renders a marking panel gated by attendance.create', () => {
    const src = read('src/features/shared/students/StudentsPage.jsx');
    assert.ok(src.includes("can('attendance.create')"));
    assert.ok(src.includes('Mark attendance — {date}'));
    assert.ok(src.includes('Mark all Present'));
    assert.ok(src.includes('Mark all Absent'));
    assert.ok(src.includes('Save attendance'));
    assert.ok(src.includes('attendanceService.markAttendance(date, records)'));
  });
});
