import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { isValidPhoneInput, phoneDigits } from '../src/utils/phone.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');

describe('phone input helper (client mirror of the server policy)', () => {
  it('accepts exactly 10 digits only (strict policy, no formatting conversion)', () => {
    assert.equal(isValidPhoneInput('9876543210'), true);
    assert.equal(isValidPhoneInput('+91 98765-43210'), false);
    assert.equal(isValidPhoneInput('(022) 1234.5678'), false);
    assert.equal(isValidPhoneInput('98765 43210'), false);
    assert.equal(phoneDigits('+91 98765-43210'), '919876543210');
  });

  it('rejects blank, letters, too few and too many digits', () => {
    assert.equal(isValidPhoneInput(''), false);
    assert.equal(isValidPhoneInput('98765abc10'), false);
    assert.equal(isValidPhoneInput('12345'), false);
    assert.equal(isValidPhoneInput('1234567890123456'), false);
  });
});

describe('Issue 2 student trade visibility wiring', () => {
  it('populates student profile.trades from the assigned tradeId', () => {
    const src = read('src/features/auth/services/authService.js');
    assert.ok(src.includes("profile.trades = profile.tradeId ? [String(profile.tradeId).trim().toUpperCase()] : [];"));
    // The student branch (via getStudent) must set it, not only teachers:
    // there are now two assignments (student + teacher branches).
    const assignments = src.match(/profile\.trades = profile\.tradeId \? \[String\(profile\.tradeId\)\.trim\(\)\.toUpperCase\(\)\] : \[\];/g) || [];
    assert.ok(assignments.length >= 2);
  });

  it('scopes TradesPage visibility to own trades for students; teachers use backend listTrades scope', () => {
    const src = read('src/features/shared/trades/TradesPage.jsx');
    assert.ok(src.includes("const isStudent = user?.role === 'student';"));
    // TEACHER: backend listTrades scopes via teacher_assignments; the
    // profile holds only the primary trade, so no client-side filter.
    assert.ok(src.includes("const myTrades = isStudent ? user.trades || [] : null;"));
    assert.ok(src.includes('No trade is assigned to you yet. Please contact your administrator'));
    assert.ok(src.includes("'Your assigned trade'"));
    // Phase 2.2 (B2): comparisons are case-insensitive.
    assert.ok(src.includes("myTrades.map((c) => String(c).trim().toUpperCase())"));
    assert.ok(src.includes("myTradeCodes.includes(String(trade.code).trim().toUpperCase())"));
  });

  it('loads trades via the trusted backend listTrades callable (Task 6), not direct Firestore reads', () => {
    const src = read('src/services/tradeService.js');
    assert.ok(src.includes("callFunction('listTrades'"));
    assert.ok(!src.includes("from 'firebase/firestore'"));
    assert.ok(!src.includes("collection(db, 'Trades')"));
    assert.ok(!src.includes("collection(db, 'Students')"));
    assert.ok(!src.includes('getTeacherScopeIds'));
  });

  it('guards TradeDetailPage for students and shows own attendance instead of a roster count', () => {
    const src = read('src/features/shared/trades/TradeDetailPage.jsx');
    // Student guard only; teacher visibility is enforced by the backend
    // listTrades scope in getTradeByCode (profile holds primary trade only).
    assert.ok(src.includes("user?.role === 'student' &&"));
    assert.ok(src.includes('label="Your attendance"'));
    // Phase 2.2 (B2): guard comparison is case-insensitive.
    assert.ok(src.includes("myTradeCodes.includes(String(found.code).trim().toUpperCase())"));
  });

  it('normalizes profile.trades to canonical upper-case codes (B2)', () => {
    const src = read('src/features/auth/services/authService.js');
    assert.ok(src.includes("[String(profile.tradeId).trim().toUpperCase()]"));
  });
});

describe('Phase 7 student details + admin email/principal controls', () => {
  it('Student Details shows Email + LOGIN ID and no Device User ID/Username labels', () => {
    const src = read('src/features/shared/students/StudentDetailPage.jsx');
    assert.ok(src.includes('<div className="k">LOGIN ID</div>'));
    assert.ok(src.includes('student.loginId'));
    assert.ok(!src.includes('Device user ID'));
    assert.ok(!src.includes('<div className="k">Username</div>'));
    assert.ok(src.includes('Copy email'));
    assert.ok(src.includes('Not assigned'));
  });

  it('student/teacher edit forms expose ADMIN email fields forwarded by services', () => {
    const students = read('src/features/shared/students/StudentsPage.jsx');
    assert.ok(students.includes('Email (ADMIN only)'));
    const teachers = read('src/features/shared/teachers/TeacherFormModal.jsx');
    assert.ok(teachers.includes('Email (ADMIN only)'));
    assert.ok(read('src/services/studentService.js').includes('payload.email = clean(data.email)'));
    assert.ok(read('src/services/teacherService.js').includes('payload.email = clean(data.email)'));
  });

  it('Principals page offers copy-email and confirmed permanent delete (ADMIN-only column)', () => {
    const src = read('src/features/shared/principals/PrincipalsPage.jsx');
    assert.ok(src.includes('Copy email'));
    assert.ok(src.includes('permanentDeletePrincipal'));
    assert.ok(src.includes('Delete principal permanently'));
    assert.ok(src.includes('email: values.email'));
    const form = read('src/features/shared/principals/PrincipalFormModal.jsx');
    assert.ok(form.includes("editing ? 'Email (ADMIN only)' : 'Email (Login ID)'"));
  });
});

describe('Phase 7 Correction manual email + Login ID sign-in', () => {
  it('student/teacher creation forms take a manual email (optional, never generated)', () => {
    const students = read('src/features/shared/students/StudentsPage.jsx');
    // Email field is present but optional (no * asterisk in edit mode)
    assert.ok(students.includes("'Email (ADMIN only)'"));
    const studentService = read('src/services/studentService.js');
    assert.ok(!studentService.includes('@lmit.edu'));
    assert.ok(!studentService.includes("throw new Error('Email is required."), 'email must be optional');
    const teacherService = read('src/services/teacherService.js');
    assert.ok(!teacherService.includes('@lmit.edu'));
    const teacherForm = read('src/features/shared/teachers/TeacherFormModal.jsx');
    assert.ok(teacherForm.includes("'Email *'"), 'teacher email is still required');
  });

  it('Login is Login ID + password only (backend resolution, no email path)', () => {
    const login = read('src/features/auth/pages/Login.jsx');
    assert.ok(login.includes('loginWithLoginId'));
    assert.ok(!login.includes('const looksLikeEmail ='));
    assert.ok(!login.includes("callFunction('resolveUsername'"));
    assert.ok(login.includes('Sign in with your Login ID'));
  });
});

describe('Phase 8 account management + teacher access', () => {
  it('Student Details offers ADMIN-only Edit Email and hides LOGIN ID from teachers', () => {
    const src = read('src/features/shared/students/StudentDetailPage.jsx');
    assert.ok(src.includes('Edit Email'));
    assert.ok(src.includes("user?.role === 'admin'"));
    assert.ok(src.includes("user?.role !== 'teacher'"));
    assert.ok(src.includes('await load()'));
  });

  it('ProfilePage has no Username row for any role and offers ADMIN self-email edit', () => {
    const src = read('src/features/shared/profile/ProfilePage.jsx');
    assert.ok(!src.includes('>Username</div>'), 'Username row must be removed from ProfilePage');
    assert.ok(src.includes('authService.updateOwnEmail(value, user.role)'));
    assert.ok(src.includes('title="Change email"'));
    const auth = read('src/features/auth/services/authService.js');
    assert.ok(auth.includes('updateOwnEmail'));
  });

  it('deletion modals no longer require typing a Login ID / trade code', () => {
    for (const rel of [
      'src/features/shared/principals/PrincipalsPage.jsx',
      'src/features/shared/teachers/TeachersPage.jsx',
      'src/features/shared/trades/TradesPage.jsx',
    ]) {
      const src = read(rel);
      assert.ok(!src.includes('Type the Login ID'), rel);
      assert.ok(!src.includes('Type the trade code'), rel);
      assert.ok(src.includes('Delete permanently'), rel);
      assert.ok(src.includes('Record type'), rel);
    }
  });

  it('Teachers list has no Teacher ID column; permanent delete remains ADMIN-permission gated', () => {
    const src = read('src/features/shared/teachers/TeachersPage.jsx');
    assert.ok(!src.includes("label: 'Teacher ID'"));
    assert.ok(src.includes("can('teacher.permanentDelete')"));
    assert.ok(src.includes("key: 'loginId', label: 'Login ID'"));
  });

  it('teacher-facing student lists omit the Login ID column', () => {
    const students = read('src/features/shared/students/StudentsPage.jsx');
    assert.ok(students.includes("user?.role === 'teacher'"));
    const detail = read('src/features/shared/trades/TradeDetailPage.jsx');
    assert.ok(detail.includes("user?.role === 'teacher'"));
  });
});

describe('Issue 3 phone capture on registration forms', () => {
  it('student create form treats phone as optional and the service forwards it when supplied', () => {
    const page = read('src/features/shared/students/StudentsPage.jsx');
    assert.ok(!page.includes("'Phone *'"), 'student phone must be optional');
    assert.ok(!page.includes('PHONE_REQUIRED_MESSAGE'));
    const service = read('src/services/studentService.js');
    assert.ok(service.includes('payload.phone = clean(data.phone)'));
  });

  it('teacher has no general Students Section: sidebar excludes teacher and /students redirects to dashboard', () => {
    const sidebar = read('src/components/layout/Sidebar.jsx');
    assert.ok(sidebar.includes("roles: ['admin', 'principal', 'student']"), 'sidebar students item must exclude teacher');
    const router = read('src/app/router/AppRouter.jsx');
    assert.ok(router.includes("user?.role === 'teacher'"), 'students route must special-case teacher');
    assert.ok(router.includes('<Navigate to="/dashboard" replace />'), 'teacher /students must redirect, not render an access-denied page');
    assert.ok(router.includes('path="students/:id"'), 'student detail (trade roster path) preserved');
    assert.ok(router.includes('path="trades/:code"'), 'trade detail preserved');
  });

  it('teacher and principal forms require phone on create', () => {
    const teacher = read('src/features/shared/teachers/TeacherFormModal.jsx');
    assert.ok(teacher.includes("label={editing ? 'Phone' : 'Phone *'}"));
    const principal = read('src/features/shared/principals/PrincipalFormModal.jsx');
    assert.ok(principal.includes("label={editing ? 'Phone' : 'Phone *'}"));
    const requests = read('src/features/shared/requests/RequestsPage.jsx');
    assert.ok(requests.includes('label="Phone *"'));
  });
});
