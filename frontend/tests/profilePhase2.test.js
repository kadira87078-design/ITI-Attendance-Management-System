import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { canDo } from '../src/constants/permissions.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');

describe('Phase 2 profile self-service (frontend wiring)', () => {
  it('permission matrix reserves profile editing for ADMIN/PRINCIPAL/TEACHER, never STUDENT', () => {
    assert.equal(canDo('admin', 'profile.edit'), true);
    assert.equal(canDo('principal', 'profile.edit'), true);
    assert.equal(canDo('teacher', 'profile.edit'), true);
    assert.equal(canDo('student', 'profile.edit'), false);
  });

  it('authService routes profile writes through updateOwnProfile and rejects direct Firestore writes', () => {
    const src = read('src/features/auth/services/authService.js');
    assert.ok(src.includes("callFunction('updateOwnProfile', { name: value })"));
    assert.ok(src.includes("callFunction('updateOwnProfile', payload)"));
    // No direct firebase/auth updateProfile or Firestore writeBatch remains.
    assert.ok(!/updateProfile\b/.test(src.slice(0, 600)));
    assert.ok(!src.includes('writeBatch'));
    assert.ok(!src.includes('updateDoc('));
    // Only phone/address are forwarded from the contact form.
    assert.ok(src.includes("if (typeof fields.phone === 'string') payload.phone = fields.phone.trim();"));
    assert.ok(src.includes("if (typeof fields.address === 'string') payload.address = fields.address.trim();"));
    assert.ok(!src.includes('fields.dateOfBirth'));
    assert.ok(!src.includes('fields.parentGuardianPhone'));
    assert.ok(
      src.includes(
        'Your contact details cannot be edited directly. Please contact your administrator for assistance.'
      )
    );
  });

  it('ProfilePage gates display name to ADMIN/PRINCIPAL and contact editing away from STUDENT', () => {
    const src = read('src/features/shared/profile/ProfilePage.jsx');
    assert.ok(src.includes("const canEditDisplayName = (isAdmin || isPrincipal) && can('profile.edit');"));
    assert.ok(src.includes("const canEditContact = (isAdmin || isPrincipal || isTeacher) && can('profile.edit');"));
    // Contact saves are diff-only (changed fields) so an unchanged legacy
    // phone can never block an address-only save (Issue 1).
    assert.ok(src.includes('authService.updateOwnProfileFields(payload, user.role)'));
    assert.ok(src.includes("if (phone.trim() !== String(user.phone || '').trim()) payload.phone = phone.trim();"));
    assert.ok(src.includes("if (address.trim() !== String(user.address || '').trim()) payload.address = address.trim();"));
    assert.ok(
      src.includes(
        'Your contact details cannot be edited directly. Please contact your administrator for assistance.'
      )
    );
    assert.ok(src.includes('Parent/Guardian phone') && src.includes('Date of birth'));
    // No editable inputs for student contact details / DOB / guardian phone.
    assert.ok(!/name="dateOfBirth"/.test(src));
    assert.ok(!/name="parentGuardianPhone"/.test(src));

    const displayStart = src.indexOf('{canEditDisplayName && (');
    const contactStart = src.indexOf('<div className="card"', displayStart);
    assert.ok(displayStart > -1 && contactStart > displayStart);
    const displayBlock = src.slice(displayStart, contactStart);
    assert.ok(displayBlock.includes('Save name'));

    const contactIdx = src.indexOf('{canEditContact ? (');
    const readOnlyIdx = src.indexOf(') : (', contactIdx);
    assert.ok(contactIdx > -1 && readOnlyIdx > contactIdx);
    const contactEditBlock = src.slice(contactIdx, readOnlyIdx);
    assert.ok(contactEditBlock.includes('name="phone"'));
    assert.ok(contactEditBlock.includes('name="address"'));
  });
});

describe('Phase 2 student default password (Fix D)', () => {
  it('new/bulk student default password is "student" in UI and service', () => {
    const page = read('src/features/shared/students/StudentsPage.jsx');
    // Task 4 (B2): the dialog displays the backend-returned initial
    // password instead of hard-coding it in the page.
    assert.ok(page.includes('result.initialPassword'));
    assert.ok(!page.includes("password: 'student'"));
    assert.ok(!page.includes("password: 'students'"));
    const service = read('src/services/studentService.js');
    assert.ok(service.includes("'student'"));
    assert.ok(!/password:\s*'students'/.test(service));
  });

  it('credential export uses backend passwordPolicy rather than hardcoding a password', () => {
    const src = read('src/services/credentialExport.js');
    assert.ok(src.includes('r.passwordPolicy'));
    assert.ok(!src.includes("'students'"));
    assert.ok(!src.includes('"students"'));
  });
});

describe('Phase 2 Principal Get Credential (Fix G)', () => {
  const src = read('src/features/shared/principals/PrincipalsPage.jsx');

  it('is ADMIN-only (principal.manage) and calls the audited adminResetPassword callable', () => {
    assert.ok(src.includes("const canManage = can('principal.manage');"));
    assert.ok(src.includes("callFunction('adminResetPassword', {"));
    assert.ok(src.includes('Get Credential'));
  });

  it('never persists the new password in Firestore or browser storage', () => {
    assert.ok(!src.includes('setDoc'));
    assert.ok(!src.includes('updateDoc'));
    assert.ok(!src.includes('localStorage'));
    assert.ok(!src.includes('sessionStorage'));
    assert.ok(!src.includes('passwordHash'));
  });

  it('enforces a 12-character minimum with confirmation and clears issued secret on close', () => {
    assert.ok(src.includes('next.length < 12'));
    assert.ok(src.includes('next !== credentialForm.confirmPassword'));
    assert.ok(src.includes('setIssuedCredential(null)'));
    const closeStart = src.indexOf('const closeCredential = () => {');
    const closeEnd = src.indexOf('};', closeStart);
    assert.ok(closeStart > -1 && closeEnd > closeStart);
    const closeBlock = src.slice(closeStart, closeEnd);
    assert.ok(closeBlock.includes('setIssuedCredential(null)'));
    assert.ok(closeBlock.includes('setCredentialForm(emptyCredentialForm)'));
  });

  it('explains that existing passwords cannot be viewed and credential is shown once', () => {
    assert.ok(src.includes('Existing passwords cannot be viewed or recovered'));
    assert.ok(src.includes('shown only once'));
  });
});

describe('Phase 2 responsive infrastructure', () => {
  it('sidebar is an off-canvas drawer with hamburger and overlay controls', () => {
    const shell = read('src/components/layout/AppShell.jsx');
    const side = read('src/components/layout/Sidebar.jsx');
    const nav = read('src/components/layout/Navbar.jsx');
    const css = read('src/styles/global.css');
    assert.ok(shell.includes('<Sidebar open={navOpen} onClose={() => setNavOpen(false)} />'));
    assert.ok(shell.includes('<Navbar navOpen={navOpen} onOpenNav={() => setNavOpen(true)} />'));
    assert.ok(side.includes('side-overlay') && side.includes('side-close'));
    assert.ok(nav.includes('Open navigation menu') && nav.includes('menu-btn'));
    assert.ok(css.includes('transform: translateX(-102%)') && css.includes('.side.open'));
  });

  it('DataTable emits data-label metadata and CSS switches tables to cards on phones', () => {
    const dt = read('src/components/common/DataTable.jsx');
    const css = read('src/styles/global.css');
    assert.ok(dt.includes('data-label={col.label}'));
    assert.ok(css.includes('content: attr(data-label)'));
    assert.ok(css.includes('table.tbl thead'));
  });
});
