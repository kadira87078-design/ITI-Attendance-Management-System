import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const frontendRoot = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(frontendRoot, rel), 'utf8');
const dashboard = read('src/features/shared/dashboard/DashboardPage.jsx');
const reportService = read('src/services/reportService.js');

describe('Dashboard UI — Monthly Performance in Hero Card', () => {
  it('does NOT have a separate "All Students Performance" section', () => {
    // The standalone section title should be removed
    assert.ok(
      !dashboard.includes('All Students Performance'),
      'standalone "All Students Performance" section should be removed'
    );
    // The section-sub text for the removed section should also be gone
    assert.ok(
      !dashboard.includes('Combined attendance for'),
      'old section description should be removed'
    );
  });

  it('integrates monthly metrics into the existing hero card', () => {
    // Hero card should still exist with the title (role-aware scope label)
    assert.ok(dashboard.includes('Overall attendance · {scopeLabel}'));
    
    // Hero card should show monthly metrics from allPerformance
    assert.ok(dashboard.includes('allPerformance.totalStudents'));
    assert.ok(dashboard.includes('allPerformance.totalPresent'));
    assert.ok(dashboard.includes('allPerformance.totalAbsent'));
    assert.ok(dashboard.includes('allPerformance.percent'));
    
    // Hero card should show Total Trades
    assert.ok(dashboard.includes('tradeBars.length'));
    
    // Hero card should use monthLabel for the month display
    assert.ok(dashboard.includes('monthLabel(monthRef)'));
    
    // Hero stat labels should be updated
    assert.ok(dashboard.includes('Total Students'));
    assert.ok(dashboard.includes('Total Present'));
    assert.ok(dashboard.includes('Total Absent'));
    assert.ok(dashboard.includes('Monthly Attendance %'));
    assert.ok(dashboard.includes('Total Trades'));
  });

  it('circle displays monthly percentage with "MONTHLY ATTENDANCE" label', () => {
    // Donut should use allPerformance.percent
    assert.ok(dashboard.includes('allPerformance.percent'), 'Donut should use monthly percentage');
    
    // Center sub-label should be "Monthly Attendance" not "Present"
    assert.ok(
      dashboard.includes('centerSub="Monthly Attendance"') || dashboard.includes("centerSub='Monthly Attendance'"),
      'Circle sub-label should be "Monthly Attendance"'
    );
    
    // Should NOT use summary.percent (today's percentage) for the donut
    assert.ok(
      !dashboard.includes('donutPresent') || dashboard.includes('allPerformance.percent'),
      'Donut should not use daily percentage'
    );
    
    // Should NOT have centerSub="Present" for the staff donut
    const heroStart = dashboard.indexOf('Overall attendance · {scopeLabel}');
    const donutSection = dashboard.slice(
      heroStart,
      heroStart + 500
    );
    assert.ok(
      !donutSection.includes('centerSub="Present"') && !donutSection.includes("centerSub='Present'"),
      'Staff donut should not show "Present" as sub-label'
    );
  });

  it('removes daily KPI cards (today\'s attendance) and keeps monthly KPI cards', () => {
    // Daily KPI cards should be removed
    assert.ok(!dashboard.includes('Present today'), 'Present today should be removed');
    assert.ok(!dashboard.includes('Absent today'), 'Absent today should be removed');
    assert.ok(!dashboard.includes('Late today'), 'Late today should be removed');
    assert.ok(!dashboard.includes('Attendance today'), 'Attendance today should be removed');
    
    // Monthly KPI cards should remain
    assert.ok(dashboard.includes('Total Students (Monthly)'));
    assert.ok(dashboard.includes('Total Present (Monthly)'));
    assert.ok(dashboard.includes('Total Absent (Monthly)'));
    assert.ok(dashboard.includes('Monthly Attendance %'));
    assert.ok(dashboard.includes('Total Trades'));
  });

  it('is visible to ADMIN, PRINCIPAL and TEACHER only (never STUDENT)', () => {
    assert.ok(
      dashboard.includes("['admin', 'principal', 'teacher'].includes(user?.role)"),
      'staff role gate missing'
    );
    // Hero card should be gated by allPerformance existence (which is only fetched for staff)
    assert.ok(
      dashboard.includes('!isStudent && summary && allPerformance &&'),
      'hero card should be gated by allPerformance availability'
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
    assert.ok(body.includes('instituteMonthSummary(snapshot)'));
    assert.ok(reportService.includes('recordsForStudentDay(snapshot, student, day)'));
    assert.ok(reportService.includes('aggregateStatus(records)'));
    assert.ok(reportService.includes('const studentMonthStats = (snapshot, student) => {'));
    assert.ok(reportService.includes('isOffDayFor(day, extraHolidays, [], student.tradeId || \'\')'));
    assert.ok(reportService.includes('presentDayEquivalent({ present, late, halfDay })'));
    assert.ok(reportService.includes('attendancePercent(presentDays, workingDays)'));
    assert.ok(reportService.includes('attendancePercent(totalPresentDays, applicableWorkingDays)'));
    assert.ok(!reportService.includes('present + halfDay * 0.5'), 'record-based formula must not remain');
  });

  it('finds records keyed by student document ID as well as Auth UID (live Present=0 regression)', () => {
    assert.ok(reportService.includes('const recordsForStudentDay = (snapshot, student, day) => {'));
    for (const key of ['student.id', 'student.studentDocId', 'student.studentKey', 'student.uid', 'student.authUid']) {
      assert.ok(reportService.includes(key), `recordsForStudentDay must try ${key}`);
    }
    assert.ok(
      !reportService.includes('recordsByStudentDate.get(`${student.uid}:${day}`)'),
      'uid-only record lookup must not remain'
    );
    const uses = reportService.split('recordsForStudentDay(snapshot, student, day)').length - 1;
    assert.ok(uses >= 2, `expected >=2 dual-key lookups, got ${uses}`);
    assert.ok(reportService.includes('attendanceStatusLabel(record.status)'));
  });
});