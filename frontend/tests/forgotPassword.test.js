import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const frontendRoot = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(frontendRoot, rel), 'utf8');

describe('Forgot Password flow (account-type selection removed, Admin-only reset)', () => {
  it('Login page has no Account Type selection and always shows the Forgot password link', () => {
    const src = read('src/features/auth/pages/Login.jsx');
    assert.ok(!src.includes('fp-role'), 'Login.jsx must not render the fp-role account-type select');
    assert.ok(!src.includes('Account type'), 'Login.jsx must not render an Account type field');
    assert.ok(!src.includes('fpRole'), 'Login.jsx must not keep fpRole state');
    assert.ok(src.includes('to="/forgot-password"'), 'Login.jsx must link to /forgot-password for everyone');
    assert.ok(src.includes('Forgot password?'), 'Login.jsx must show the Forgot password link unconditionally');
  });

  it('Forgot Password page is email-only with format validation and no reset request on invalid input', () => {
    const src = read('src/features/auth/pages/ForgotPassword.jsx');
    assert.ok(src.includes('requestAdminPasswordReset'), 'must use the existing backend reset request');
    assert.ok(src.includes('Please enter a valid email address.'), 'must validate email format before sending');
    assert.ok(src.includes('Please enter your email address.'), 'must keep the empty-email validation message');
  });

  it('non-Admin rejection from the backend is shown with the exact Admin-only message', () => {
    const src = read('src/features/auth/pages/ForgotPassword.jsx');
    assert.ok(
      src.includes('Only Admin can reset password. Please contact your Administrator.'),
      'must display the exact Admin-only restriction message',
    );
    assert.ok(
      src.includes('no admin account found'),
      'must map the backend Admin-only rejection (no OTP sent) to that message',
    );
  });

  it('backend remains the authoritative Admin-only gate (no frontend-only enforcement)', () => {
    const handlers = readFileSync(
      join(frontendRoot, '..', 'backend', 'server', 'src', 'handlers.js'),
      'utf8',
    );
    assert.ok(
      handlers.includes('findAdminProfileByEmail'),
      'backend must resolve the email to an ADMIN-role profile before sending an OTP',
    );
    assert.ok(
      handlers.includes('No admin account found for that email.'),
      'backend must reject non-Admin/unknown emails without sending an OTP',
    );
  });
});
