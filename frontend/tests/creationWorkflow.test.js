import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const frontendRoot = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(frontendRoot, rel), 'utf8');

describe('creation workflow credential display (Task 4 B2/B3)', () => {
  it('student dialog uses backend-returned credentials (no hard-coded password)', () => {
    const page = read('src/features/shared/students/StudentsPage.jsx');
    assert.ok(page.includes('result.initialPassword'), 'must display the backend-returned initial password');
    assert.ok(page.includes('result.loginId'), 'must display the backend-generated Login ID');
    assert.ok(!page.includes("password: 'student'"), 'must not hard-code the student password');
    assert.ok(page.includes('Sign in using Login ID and Password.'), 'must use the Login ID + Password instruction');
    // Credentials are only staged after a successful createStudent await.
    const createIdx = page.indexOf('await studentService.createStudent(form)');
    const stageIdx = page.indexOf('setCreatedCredentials({');
    assert.ok(createIdx > -1 && stageIdx > createIdx, 'credentials must be staged only after successful creation');
  });

  it('student creation accepts optional trade in service and form', () => {
    const service = read('src/services/studentService.js');
    assert.ok(!service.includes('Trade is required to create a student account'), 'service must not require trade');
    const page = read('src/features/shared/students/StudentsPage.jsx');
    assert.ok(!page.includes('Trade is required to create a student account'), 'form must not require trade');
    assert.ok(page.includes('Trade is optional'), 'create form must allow unassigned creation');
  });

  it('teacher dialog shows backend credentials with copy, only after successful creation (B3)', () => {
    const page = read('src/features/shared/assignments/AssignmentsPage.jsx');
    assert.ok(page.includes('await teacherService.createTeacher(values)'));
    assert.ok(page.includes('result.initialPassword'), 'must display the backend-returned initial password');
    assert.ok(page.includes('result.loginId'), 'must display the backend-generated Login ID');
    assert.ok(page.includes('Sign in using Login ID and Password.'), 'must use the Login ID + Password instruction');
    assert.ok(page.includes('Copy credentials'), 'must offer a copy action');
    assert.ok(page.includes('buildCredentialText'), 'copy must reuse the shared credential formatter');
    const createIdx = page.indexOf('await teacherService.createTeacher(values)');
    const stageIdx = page.indexOf('setCreatedTeacherCredentials({');
    assert.ok(createIdx > -1 && stageIdx > createIdx, 'credentials must be staged only after successful creation');
  });

  it('teacher service forwards backend credentials (no hard-coded password policy text)', () => {
    const service = read('src/services/teacherService.js');
    assert.ok(service.includes('initialPassword: result.initialPassword'));
    assert.ok(service.includes('loginId: result.loginId'));
  });
});
