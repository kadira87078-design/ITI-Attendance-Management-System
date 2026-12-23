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

describe('removed batch functionality', () => {
  it('batch UI/service files are gone', () => {
    assert.equal(existsSync(join(frontendRoot, 'src/features/shared/batches/BatchesPage.jsx')), false);
    assert.equal(existsSync(join(frontendRoot, 'src/services/batchService.js')), false);
    assert.equal(existsSync(join(frontendRoot, 'src/utils/studentImport.js')), false);
  });

  it('no frontend source imports the removed batch/import modules', () => {
    const offenders = ['services/batchService', 'utils/studentImport', 'BatchesPage', 'studentImport.test'];
    for (const file of listSourceFiles('src')) {
      const src = read(file);
      for (const offender of offenders) {
        assert.ok(!src.includes(offender), `${file} still references ${offender}`);
      }
    }
  });

  it('no batch permissions remain in the permission matrix', async () => {
    const { PERMISSIONS } = await import('../src/constants/permissions.js');
    for (const role of Object.keys(PERMISSIONS)) {
      for (const permission of PERMISSIONS[role]) {
        assert.ok(!/^batch\./.test(permission), `${permission} should not exist`);
        assert.ok(!permission.startsWith('student.export'), `${permission} should not exist`);
      }
    }
  });
});

describe('removed student import/export options', () => {
  it('StudentsPage no longer contains legacy import/export handlers or buttons', () => {
    const src = read('src/features/shared/students/StudentsPage.jsx');
    assert.ok(!src.includes('openImport'), 'StudentsPage must not contain openImport');
    assert.ok(!src.includes('importFileRef'), 'StudentsPage must not contain importFileRef');
    assert.ok(!src.includes('Export CSV'));
    assert.ok(!src.includes('downloadCsv'));
    assert.ok(!src.includes('INSTITUTE'), 'StudentsPage must not contain credential export constants');
  });
  it('StudentDetailPage no longer contains an Export CSV button', () => {
    const src = read('src/features/shared/students/StudentDetailPage.jsx');
    assert.ok(!src.includes('Export CSV'));
    assert.ok(!src.includes('downloadCsv'));
  });
  it('the Assign page keeps Add Teacher / Add Principal actions', () => {
    const src = read('src/features/shared/assignments/AssignmentsPage.jsx');
    assert.ok(src.includes('Add Teacher'));
    assert.ok(src.includes('Add Principal'));
  });
});
