import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const frontendRoot = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(frontendRoot, rel), 'utf8');
const dashboard = read('src/features/shared/dashboard/DashboardPage.jsx');
const reportService = read('src/services/reportService.js');

describe('All Students Performance dashboard section', () => {
  it('renders the section with the four required statistics', () => {
    assert.ok(dashboard.includes('All Students Performance'));
    for (const label of [
      'Total Students',
      'Total Present',
      'Total Absent',
      'Overall Attendance Percentage'
    ]) {
      assert.ok(dashboard.includes(label), `missing stat label: ${label}`);
    }
    assert.ok(dashboard.includes('allPerformance.totalStudents'));
    assert.ok(dashboard.includes('allPerformance.totalPresent'));
    assert.ok(dashboard.includes('allPerformance.totalAbsent'));
    assert.ok(dashboard.includes('allPerformance.percent'));
  });

  it('is visible to ADMIN, PRINCIPAL and TEACHER only (never STUDENT)', () => {
    assert.ok(
      dashboard.includes("['admin', 'principal', 'teacher'].includes(user?.role)"),
      'staff role gate missing'
    );
    assert.ok(
      dashboard.includes('canViewAllStudentsPerformance && allPerformance'),
      'section must be gated by canViewAllStudentsPerformance'
    );
    // The aggregate is only fetched for staff roles.
    assert.ok(
      dashboard.includes('reportService.getAllStudentsPerformance(monthRef, extraHolidays)'),
      'dashboard must load the aggregate via reportService'
    );
    const fetchAt = dashboard.indexOf('? reportService.getAllStudentsPerformance(monthRef, extraHolidays)');
    assert.ok(fetchAt > -1, 'fetch must be guarded by the staff gate');
    assert.ok(
      dashboard.slice(fetchAt - 60, fetchAt).includes('canViewAllStudentsPerformance'),
      'fetch must be guarded by the staff gate'
    );
  });

  it('student dashboard sections remain unchanged', () => {
    assert.ok(dashboard.includes("isStudent ? 'Student Dashboard' : 'Dashboard'"));
    assert.ok(dashboard.includes('Your attendance this month'));
    assert.ok(dashboard.includes('My attendance records'));
    assert.ok(dashboard.includes('attendanceService.getStudentMonth'));
  });

  it('aggregate reuses the shared month snapshot and de-duplicates by student+date', () => {
    assert.ok(reportService.includes('async getAllStudentsPerformance(monthRefKey, extraHolidays = [])'));
    const body = reportService.slice(reportService.indexOf('getAllStudentsPerformance'));
    assert.ok(body.includes('loadMonthSnapshot(monthRefKey, extraHolidays)'));
    assert.ok(body.includes('recordsForStudentDay(snapshot, student, day)'));
    assert.ok(body.includes('aggregateStatus(records)'));
    // Off days excluded via the snapshot workingDays; percent uses the
    // same denominator as the per-trade month stats.
    assert.ok(body.includes('snapshot.workingDays.forEach'));
    assert.ok(body.includes('present + halfDay * 0.5'));
    assert.ok(body.includes('snapshot.students.length * snapshot.workingDays.length'));
  });

  it('finds records keyed by student document ID as well as Auth UID (live Present=0 regression)', () => {
    // Production regression: sync records carry studentUid=studentDocId
    // while the student list's `uid` is the Auth UID; a uid-only lookup
    // missed every record and reported Total Present = 0.
    assert.ok(reportService.includes('const recordsForStudentDay = (snapshot, student, day) => {'));
    for (const key of ['student.id', 'student.studentDocId', 'student.studentKey', 'student.uid', 'student.authUid']) {
      assert.ok(reportService.includes(key), `recordsForStudentDay must try ${key}`);
    }
    // No student-keyed aggregation may fall back to a uid-only lookup.
    assert.ok(
      !reportService.includes('recordsByStudentDate.get(`${student.uid}:${day}`)'),
      'uid-only record lookup must not remain (docId-keyed records would be missed)'
    );
    const uses = reportService.split('recordsForStudentDay(snapshot, student, day)').length - 1;
    assert.ok(uses >= 3, `expected >=3 dual-key lookups (all-students, per-trade, watchlist), got ${uses}`);
    // Status normalization guard stays: uppercase backend statuses must
    // still aggregate to the capitalized labels used by the counters.
    assert.ok(reportService.includes('attendanceStatusLabel(record.status)'));
  });
});
