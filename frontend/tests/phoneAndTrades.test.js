import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { isValidPhoneInput, phoneDigits } from '../src/utils/phone.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');

describe('phone input helper (client mirror of the server policy)', () => {
  it('accepts canonical formats and strips to digits', () => {
    assert.equal(isValidPhoneInput('+91 98765-43210'), true);
    assert.equal(isValidPhoneInput('(022) 1234.5678'), true);
    assert.equal(isValidPhoneInput('9876543210'), true);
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

  it('scopes TradesPage visibility to own trades for students as well as teachers', () => {
    const src = read('src/features/shared/trades/TradesPage.jsx');
    assert.ok(src.includes("const isStudent = user?.role === 'student';"));
    assert.ok(src.includes("const myTrades = isTeacher || isStudent ? user.trades || [] : null;"));
    assert.ok(src.includes('No trade is assigned to you yet. Please contact your administrator'));
    assert.ok(src.includes("'Your assigned trade'"));
    // Phase 2.2 (B2): comparisons are case-insensitive.
    assert.ok(src.includes("myTrades.map((c) => String(c).trim().toUpperCase())"));
    assert.ok(src.includes("myTradeCodes.includes(String(trade.code).trim().toUpperCase())"));
  });

  it('resolves the student enrollment trade via backend/cached profile, not students/{uid}', () => {
    const src = read('src/services/tradeService.js');
    assert.ok(!src.includes("doc(db, 'students', uid)"));
    assert.ok(src.includes("callFunction('getStudent', { studentUid: uid })"));
    assert.ok(src.includes('getCachedProfile()'));
  });

  it('guards TradeDetailPage for students and shows own attendance instead of a roster count', () => {
    const src = read('src/features/shared/trades/TradeDetailPage.jsx');
    assert.ok(src.includes("(user?.role === 'teacher' || user?.role === 'student')"));
    assert.ok(src.includes('label="Your attendance"'));
    // Phase 2.2 (B2): guard comparison is case-insensitive.
    assert.ok(src.includes("myTradeCodes.includes(String(found.code).trim().toUpperCase())"));
  });

  it('normalizes profile.trades to canonical upper-case codes (B2)', () => {
    const src = read('src/features/auth/services/authService.js');
    assert.ok(src.includes("[String(profile.tradeId).trim().toUpperCase()]"));
  });
});

describe('Issue 3 phone capture on registration forms', () => {
  it('student create form requires phone and the service forwards it', () => {
    const page = read('src/features/shared/students/StudentsPage.jsx');
    assert.ok(page.includes("label={editing ? 'Phone' : 'Phone *'}"));
    assert.ok(page.includes('PHONE_REQUIRED_MESSAGE'));
    const service = read('src/services/studentService.js');
    assert.ok(service.includes('payload.phone = clean(data.phone)'));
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
