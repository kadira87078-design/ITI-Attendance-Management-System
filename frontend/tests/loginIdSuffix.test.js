import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const frontendRoot = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(frontendRoot, rel), 'utf8');

const listSourceFiles = (rel, acc = []) => {
  const abs = join(frontendRoot, rel);
  if (!existsSync(abs)) return acc;
  for (const entry of readdirSync(abs)) {
    const full = join(rel, entry);
    if (statSync(join(frontendRoot, full)).isDirectory()) {
      listSourceFiles(full, acc);
    } else if (/\.(js|jsx)$/.test(entry)) {
      acc.push(full);
    }
  }
  return acc;
};

const backendHandlersPath = join(frontendRoot, '..', 'backend', 'server', 'src', 'handlers.js');

describe('Login ID suffix contract (@LMIT)', () => {
  it('no frontend source contains the incorrect @LMTI suffix', () => {
    const offenders = [];
    for (const file of listSourceFiles('src')) {
      if (read(file).includes('@LMTI')) offenders.push(file);
    }
    assert.deepEqual(offenders, []);
  });

  it('the Login page placeholder uses the authoritative @LMIT suffix', () => {
    const src = read('src/features/auth/pages/Login.jsx');
    assert.ok(src.includes('9601ELEC@LMIT'), 'Login.jsx placeholder must be 9601ELEC@LMIT');
  });

  it('the Login page is Login ID + password only (no email requirement, no resolveUsername)', () => {
    const src = read('src/features/auth/pages/Login.jsx');
    assert.ok(src.includes('loginWithLoginId'), 'Login.jsx must use the Login ID login flow');
    assert.ok(!src.includes('resolveUsername'), 'Login.jsx must not resolve via resolveUsername');
    assert.ok(!src.includes('Sign in with Email'), 'Login.jsx must not ask for an email');
  });

  it('teacher Login ID displays use {Trade}{DDMMYYYY}@LMIT (never TRADE@YEAR)', () => {
    const service = read('src/services/teacherService.js');
    assert.ok(service.includes('@LMIT'), 'teacherService must derive the @LMIT Login ID');
    assert.ok(!service.includes('`${teacher.tradeId}@${joiningYearOf(teacher)}`'));
    const modal = read('src/features/shared/teachers/TeacherFormModal.jsx');
    assert.ok(modal.includes('@LMIT'), 'TeacherFormModal must preview the @LMIT Login ID');
    assert.ok(!modal.includes('TRADE@JOINING_YEAR'), 'TeacherFormModal must not mention TRADE@JOINING_YEAR');
  });

  it('StudentsPage Login ID preview uses @LMIT', () => {
    const src = read('src/features/shared/students/StudentsPage.jsx');
    assert.ok(src.includes('@LMIT'), 'StudentsPage must derive the Login ID with @LMIT');
    assert.ok(!src.includes('@LMTI'), 'StudentsPage must not contain @LMTI');
  });

  it('authService Login ID examples and comments use @LMIT', () => {
    const src = read('src/features/auth/services/authService.js');
    assert.ok(src.includes('@LMIT'), 'authService must reference @LMIT');
    assert.ok(!src.includes('@LMTI'), 'authService must not contain @LMTI');
  });

  it('the backend is authoritative: uses @LMIT and documents the ROLL+TRADE@LMIT format', () => {
    const src = readFileSync(backendHandlersPath, 'utf8');
    assert.ok(src.includes('@LMIT'), 'backend handlers must use @LMIT');
    assert.ok(!src.includes('@LMTI'), 'backend handlers must not contain @LMTI');
    assert.ok(src.includes('ROLL+TRADE@LMIT'), 'backend must document the ROLL+TRADE@LMIT format');
  });

  it('backend student Login ID generation ends with @LMIT (never @LMTI)', () => {
    const src = readFileSync(backendHandlersPath, 'utf8');
    // The generation expressions concatenate roll + trade then append the suffix.
    assert.ok(/@LMIT`/.test(src), 'expected a template literal ending in @LMIT');
    assert.ok(!/@LMTI/.test(src));
  });
});
