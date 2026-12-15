import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PERMISSIONS, canDo } from '../src/constants/permissions.js';
import { normalizeRole, toBackendRole } from '../src/constants/roles.js';

describe('role mapping', () => {
  it('maps all four backend roles including ADMIN', () => {
    assert.equal(normalizeRole('ADMIN'), 'admin');
    assert.equal(normalizeRole('PRINCIPAL'), 'principal');
    assert.equal(normalizeRole('TEACHER'), 'teacher');
    assert.equal(normalizeRole('STUDENT'), 'student');
    assert.equal(normalizeRole('admin'), 'admin');
    assert.equal(normalizeRole('unknown'), null);
    assert.equal(normalizeRole(null), null);
  });

  it('maps frontend roles back to backend roles', () => {
    assert.equal(toBackendRole('admin'), 'ADMIN');
    assert.equal(toBackendRole('principal'), 'PRINCIPAL');
    assert.equal(toBackendRole('teacher'), 'TEACHER');
    assert.equal(toBackendRole('student'), 'STUDENT');
    assert.equal(toBackendRole('nope'), null);
  });
});

describe('permission matrix', () => {
  it('ADMIN holds management, credential, reset and audit permissions', () => {
    for (const permission of [
      'student.create', 'teacher.create', 'principal.manage', 'account.create',
      'credentials.export', 'password.reset', 'audit.view', 'database.view',
    ]) {
      assert.equal(canDo('admin', permission), true, permission);
    }
  });

  it('PRINCIPAL is read-only plus credential export and audit view', () => {
    for (const permission of ['dashboard.view', 'student.view', 'teacher.view', 'audit.view', 'database.view']) {
      assert.equal(canDo('principal', permission), true, permission);
    }
    for (const permission of [
      'student.create', 'student.edit', 'teacher.create', 'trade.create',
      'principal.manage', 'account.create', 'password.reset', 'assignment.manage',
      'credentials.export',
    ]) {
      assert.equal(canDo('principal', permission), false, permission);
    }
  });

  it('TEACHER and STUDENT cannot export credentials or reset passwords', () => {
    for (const role of ['teacher', 'student']) {
      assert.equal(canDo(role, 'credentials.export'), false, role);
      assert.equal(canDo(role, 'password.reset'), false, role);
      assert.equal(canDo(role, 'principal.manage'), false, role);
      assert.equal(canDo(role, 'database.view'), false, role);
    }
  });

  it('every role has a defined permission list', () => {
    for (const role of ['admin', 'principal', 'teacher', 'student']) {
      assert.ok(Array.isArray(PERMISSIONS[role]), role);
    }
  });
});
