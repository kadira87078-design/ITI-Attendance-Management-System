import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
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

describe('Task 6 trade listing via trusted backend', () => {
  it('tradeService uses the listTrades callable and performs no direct Firestore reads', () => {
    const src = read('src/services/tradeService.js');
    assert.ok(src.includes("callFunction('listTrades'"), 'getTrades must call the backend listTrades');
    assert.ok(!src.includes("from 'firebase/firestore'"), 'tradeService must not import Firestore');
    assert.ok(!src.includes("collection(db, 'Trades')"));
    assert.ok(!src.includes("collection(db, 'Students')"));
    assert.ok(!src.includes('getTeacherScopeIds'));
  });

  it('assignmentService uses the listTeacherAssignments callable (no direct legacy read)', () => {
    const src = read('src/services/assignmentService.js');
    assert.ok(src.includes("callFunction('listTeacherAssignments'"));
    assert.ok(!src.includes("from 'firebase/firestore'"));
    assert.ok(!src.includes("collection(db, 'teacher_assignments')"));
  });

  it('no frontend service performs direct Trades/Students enrollment reads in the trade-listing path', () => {
    const offenders = [];
    for (const file of listSourceFiles('src/services')) {
      const src = read(file);
      if (src.includes("collection(db, 'Trades')") || src.includes('collection(db, "Trades")')) {
        offenders.push(file);
      }
    }
    assert.deepEqual(offenders, []);
  });

  it('student form consumes tradeService.getTrades for its dropdown (loading/error states present)', () => {
    const page = read('src/features/shared/students/StudentsPage.jsx');
    assert.ok(page.includes('tradeService.getTrades()'));
    assert.ok(page.includes('loadError'), 'StudentsPage must surface load errors');
    assert.ok(page.includes('Loader'), 'StudentsPage must show loading state');
  });

  it('teacher form and assign page consume the backend-backed trade service', () => {
    const assignments = read('src/features/shared/assignments/AssignmentsPage.jsx');
    assert.ok(assignments.includes('tradeService.getTrades()'));
    assert.ok(assignments.includes('assignmentService.listAssignments()'));
    const teachers = read('src/features/shared/teachers/TeachersPage.jsx');
    assert.ok(teachers.includes('tradeService.getTrades()'));
  });

  it('trades page surfaces loading and error states for the listing', () => {
    const page = read('src/features/shared/trades/TradesPage.jsx');
    assert.ok(page.includes('tradeService.getTrades()'));
    assert.ok(page.includes('loadError') || page.includes('Loader'));
  });
});
