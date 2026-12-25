import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '../../../components/common/Button';
import { Input } from '../../../components/common/Input';
import { authService } from '../services/authService';

// ADMIN-only password reset via email OTP.
// Steps: (1) enter the ADMIN email, (2) enter the OTP sent to that email,
// (3) set a new password (twice) and confirm. The OTP is generated and
// verified by the backend; it is never shown in the frontend.
export const ForgotPassword = () => {
  const [step, setStep] = useState('email'); // email | otp | password | done
  const [email, setEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const submitEmail = async (e) => {
    e.preventDefault();
    const value = email.trim();
    if (!value) {
      setError('Please enter your email address.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      setError('Please enter a valid email address.');
      return;
    }
    setError('');
    setLoading(true);
    try {
      await authService.requestAdminPasswordReset(value);
      setStep('otp');
    } catch (err) {
      // The backend is authoritative: it only sends an OTP when the email
      // belongs to an ACTIVE ADMIN profile, and rejects every other
      // address (teacher/student/unknown) without sending anything.
      // Surface that rejection with the Admin-only restriction message.
      if (/no admin account found/i.test(String(err?.message || ''))) {
        setError('Only Admin can reset password. Please contact your Administrator.');
      } else {
        setError(err.message || 'Could not process the request. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  const submitOtp = async (e) => {
    e.preventDefault();
    if (!otp.trim()) {
      setError('Please enter the verification code.');
      return;
    }
    setError('');
    setLoading(true);
    try {
      await authService.verifyAdminPasswordResetOtp(email, otp);
      setStep('password');
    } catch (err) {
      setError(err.message || 'Verification failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const submitPassword = async (e) => {
    e.preventDefault();
    if (!newPassword) {
      setError('Enter a new password.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError('New passwords do not match.');
      return;
    }
    setError('');
    setLoading(true);
    try {
      await authService.completeAdminPasswordReset(email, newPassword, confirmNewPassword);
      setStep('done');
    } catch (err) {
      setError(err.message || 'Could not reset the password. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-page">
      <div className="card login-card">
        <img className="logo" src="/assets/logo.png" alt="Lalji Mehrotra Technical Institute logo" />
        <h1>Forgot password</h1>
        <p className="login-sub">
          {step === 'email' && 'Enter your registered email address. A verification code will be sent to that address.'}
          {step === 'otp' && 'Enter the verification code sent to your email.'}
          {step === 'password' && 'Set a new password for your ADMIN account.'}
          {step === 'done' && 'Your password has been changed successfully.'}
        </p>

        {error && (
          <div className="error-banner" role="alert">
            {error}
          </div>
        )}

        {step === 'email' && (
          <form onSubmit={submitEmail} noValidate>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
              <Input
                label="Email"
                name="email"
                type="email"
                autoComplete="email"
                placeholder="Your registered email address"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <Button type="submit" variant="primary" disabled={loading} style={{ width: '100%', padding: 10 }}>
                {loading ? 'Sending…' : 'Continue'}
              </Button>
            </div>
          </form>
        )}

        {step === 'otp' && (
          <form onSubmit={submitOtp} noValidate>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
              <Input
                label="Verification code"
                name="otp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="Enter the code from the email"
                value={otp}
                onChange={(e) => setOtp(e.target.value)}
              />
              <Button type="submit" variant="primary" disabled={loading} style={{ width: '100%', padding: 10 }}>
                {loading ? 'Verifying…' : 'Verify OTP'}
              </Button>
            </div>
          </form>
        )}

        {step === 'password' && (
          <form onSubmit={submitPassword} noValidate>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
              <Input
                label="New Password"
                name="newPassword"
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
              <Input
                label="Confirm New Password"
                name="confirmNewPassword"
                type="password"
                autoComplete="new-password"
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
              />
              <Button type="submit" variant="primary" disabled={loading} style={{ width: '100%', padding: 10 }}>
                {loading ? 'Changing…' : 'Change Password'}
              </Button>
            </div>
          </form>
        )}

        {step === 'done' && (
          <div className="error-banner" style={{ background: '#e6f7ef', borderColor: '#bfe6d2', color: '#138454' }} role="status">
            Your password has been changed successfully. You can now sign in with the new password.
          </div>
        )}

        <div style={{ textAlign: 'center', marginTop: 14 }}>
          <Link to="/login">Back to login</Link>
        </div>
      </div>
    </div>
  );
};
