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
    assert.ok(body.includes('recordsByStudentDate.get(`${student.uid}:${day}`)'));
    assert.ok(body.includes('aggregateStatus(records)'));
    // Off days excluded via the snapshot workingDays; percent uses the
    // same denominator as the per-trade month stats.
    assert.ok(body.includes('snapshot.workingDays.forEach'));
    assert.ok(body.includes('present + halfDay * 0.5'));
    assert.ok(body.includes('snapshot.students.length * snapshot.workingDays.length'));
  });
});
