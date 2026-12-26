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

  it('ProfilePage gates display name to ADMIN/PRINCIPAL and contact editing away from TEACHER/STUDENT', () => {
    const src = read('src/features/shared/profile/ProfilePage.jsx');
    assert.ok(src.includes("const canEditDisplayName = (isAdmin || isPrincipal) && can('profile.edit');"));
    assert.ok(src.includes("const canEditContact = (isAdmin || isPrincipal) && can('profile.edit');"));
    // Contact saves are diff-only (changed fields) so an unchanged legacy
    // phone can never block an address-only save (Issue 1).
    assert.ok(src.includes('authService.updateOwnProfileFields(payload, user.role)'));
    assert.ok(src.includes('payload.phone = phone.trim();'));
    assert.ok(src.includes('isValidPhoneInput(phone)'));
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

describe('Principal custom Login ID + persistent notifications (frontend wiring)', () => {
  it('Principal creation requires an Admin-entered custom Login ID (no sequential generation in UI)', () => {
    const modal = read('src/features/shared/principals/PrincipalFormModal.jsx');
    assert.ok(modal.includes('name="loginId"'), 'create form must include the Login ID input');
    assert.ok(modal.includes('Login ID (custom)'), 'Login ID input must be labelled custom');
    assert.ok(modal.includes('loginId: values.loginId') === false, 'modal submits form values, not a generated ID');
    assert.ok(modal.includes('form.loginId.trim().toUpperCase()'), 'Login ID is normalized before submit');
    assert.ok(!modal.includes('PRINCIPAL001@LMIT`'), 'no hard-coded sequential Login ID in the modal');
    const assign = read('src/features/shared/assignments/AssignmentsPage.jsx');
    assert.ok(assign.includes('loginId: values.loginId'), 'createPrincipal call must forward the custom Login ID');
  });

  it('NotificationContext loads persistent server notifications and syncs read state', () => {
    const src = read('src/contexts/NotificationContext.jsx');
    assert.ok(src.includes("callFunction('listMyNotifications'"), 'must fetch backend notifications');
    assert.ok(src.includes("callFunction('markNotificationRead'"), 'must persist single read state');
    assert.ok(src.includes("callFunction('markAllNotificationsRead'"), 'must persist mark-all-read state');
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

describe('Principal Get Credential removed (adminResetPassword removed)', () => {
  const src = read('src/features/shared/principals/PrincipalsPage.jsx');

  it('does not call the adminResetPassword callable', () => {
    assert.ok(!src.includes('adminResetPassword'));
  });

  it('does not contain the Get Credential modal', () => {
    assert.ok(!src.includes('Get Credential'));
    assert.ok(!src.includes('credentialTarget'));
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
