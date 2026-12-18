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
  it('ADMIN holds management, credential and reset permissions (no audit/database)', () => {
    for (const permission of [
      'student.create', 'teacher.create', 'principal.manage', 'account.create',
      'credentials.export', 'password.reset',
    ]) {
      assert.equal(canDo('admin', permission), true, permission);
    }
    // Audit Logs + Database Live View are PRINCIPAL-only now.
    assert.equal(canDo('admin', 'audit.view'), false);
    assert.equal(canDo('admin', 'database.view'), false);
  });

  it('PRINCIPAL is read-only plus credential export (no audit/database)', () => {
    for (const permission of ['dashboard.view', 'student.view', 'teacher.view', 'credentials.export']) {
      assert.equal(canDo('principal', permission), true, permission);
    }
    for (const permission of [
      'student.create', 'student.edit', 'teacher.create', 'trade.create',
      'principal.manage', 'account.create', 'password.reset', 'assign.manage',
      'audit.view', 'database.view',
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

  it('holiday requests: TEACHER/STUDENT submit, PRINCIPAL approves, ADMIN none', () => {
    assert.equal(canDo('teacher', 'request.create'), true);
    assert.equal(canDo('student', 'request.create'), true);
    assert.equal(canDo('student', 'request.view'), true);
    assert.equal(canDo('principal', 'request.approve'), true);
    assert.equal(canDo('principal', 'request.reject'), true);
    assert.equal(canDo('principal', 'request.create'), false);
    for (const permission of ['request.create', 'request.approve', 'request.reject']) {
      assert.equal(canDo('admin', permission), false, `admin ${permission}`);
    }
    assert.equal(canDo('teacher', 'request.approve'), false);
    assert.equal(canDo('student', 'request.approve'), false);
  });

  it('permanent trade deletion is ADMIN-only', () => {
    assert.equal(canDo('admin', 'trade.permanentDelete'), true);
    for (const role of ['principal', 'teacher', 'student']) {
      assert.equal(canDo(role, 'trade.permanentDelete'), false, role);
    }
  });

  it('batch functionality is fully removed from permissions', () => {
    for (const permission of [
      'batch.view', 'batch.create', 'batch.edit', 'batch.delete',
      'batch.assign', 'batch.permanentDelete', 'student.export',
    ]) {
      assert.equal(canDo('admin', permission), false, permission);
      assert.equal(canDo('principal', permission), false, permission);
      assert.equal(canDo('teacher', permission), false, permission);
      assert.equal(canDo('student', permission), false, permission);
    }
  });

  it('permanent teacher deletion is ADMIN-only', () => {
    assert.equal(canDo('admin', 'teacher.permanentDelete'), true);
    for (const role of ['principal', 'teacher', 'student']) {
      assert.equal(canDo(role, 'teacher.permanentDelete'), false, role);
    }
  });

  it('every role has a defined permission list', () => {
    for (const role of ['admin', 'principal', 'teacher', 'student']) {
      assert.ok(Array.isArray(PERMISSIONS[role]), role);
    }
  });
});
