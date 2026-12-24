import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { Button } from '../../../components/common/Button';
import { Input } from '../../../components/common/Input';
import { Loader } from '../../../components/common/Loader';

export const Login = () => {
  const { user, loginWithLoginId, initializing, sessionError, setSessionError } = useAuth();
  const navigate = useNavigate();
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [loading, setLoading] = useState(false);
  // The Forgot password? link is shown only when the selected account type
  // is ADMIN (teachers and principals never see it).
  const [fpRole, setFpRole] = useState('admin');

  useEffect(() => {
    document.title = 'Login | Lalji Mehrotra Technical Institute Attendance System';
  }, []);

  useEffect(() => {
    if (sessionError) setError(sessionError);
  }, [sessionError]);

  if (initializing) return <Loader label="Restoring session…" />;
  if (user) return <Navigate to="/dashboard" replace />;

  const submit = async (e) => {
    e.preventDefault();
    const errs = {};
    if (!loginId.trim()) errs.loginId = 'Login ID is required';
    if (!password) errs.password = 'Password is required';
    setFieldErrors(errs);
    if (Object.keys(errs).length) return;

    setError('');
    setSessionError?.('');
    setLoading(true);
    try {
      // Login ID + Password only (all roles). The backend resolves the
      // Login ID to the account; Firebase Auth verifies the password.
      // No email is ever entered or required by the user.
      await loginWithLoginId(loginId.trim(), password);
      navigate('/dashboard', { replace: true });
    } catch (err) {
      const message = String(err?.message || '');
      if (/not active|disabled|has been disabled/i.test(message)) {
        setError('Your account is not active. Contact the administrator.');
      } else if (/unavailable|network|cannot reach/i.test(message)) {
        setError('Could not reach the sign-in server. Please wait a moment and try again.');
      } else {
        // Anti-enumeration: unknown Login ID and wrong password share one message.
        setError('Invalid login ID or password. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-page">
      <div className="card login-card">
        <img className="logo" src="/assets/logo.png" alt="Lalji Mehrotra Technical Institute logo" />
        <h1>Lalji Mehrotra Technical Institute Attendance System</h1>
        <p className="login-sub">Sign in with your Login ID</p>

        {error && (
          <div className="error-banner" role="alert">
            {error}
          </div>
        )}

        <form onSubmit={submit} noValidate>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
            <Input
              label="Login ID"
              name="loginId"
              type="text"
              autoComplete="username"
              placeholder="e.g. 9601ELEC@LMIT"
              value={loginId}
              onChange={(e) => setLoginId(e.target.value)}
              error={fieldErrors.loginId}
            />
            <div>
              <label className="field" htmlFor="password">
                Password
              </label>
              <div className="pw-wrap">
                <input
                  id="password"
                  className="input"
                  type={showPw ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="Enter your password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  style={{ paddingRight: 40 }}
                />
                <button
                  type="button"
                  className="pw-toggle"
                  onClick={() => setShowPw((s) => !s)}
                  aria-label={showPw ? 'Hide password' : 'Show password'}
                >
                  {showPw ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
              {fieldErrors.password && <div className="field-error">{fieldErrors.password}</div>}
            </div>
            <Button type="submit" variant="primary" disabled={loading} style={{ width: '100%', padding: 10 }}>
              {loading ? 'Signing in…' : 'Sign in'}
            </Button>
          </div>
        </form>

        <div style={{ textAlign: 'center', marginTop: 14 }}>
          <label htmlFor="fp-role" style={{ color: 'var(--muted)', fontSize: 12.5 }}>Account type</label>
          <select
            id="fp-role"
            value={fpRole}
            onChange={(e) => setFpRole(e.target.value)}
            style={{ marginTop: 4 }}
          >
            <option value="admin">ADMIN</option>
            <option value="principal">PRINCIPAL</option>
            <option value="teacher">TEACHER</option>
            <option value="student">STUDENT</option>
          </select>
          {fpRole === 'admin' && (
            <div style={{ marginTop: 14 }}>
              <Link to="/forgot-password">Forgot password?</Link>
            </div>
          )}
        </div>

        <p style={{ margin: '14px 0 0', color: 'var(--muted)', fontSize: 12.5, textAlign: 'center' }}>
          Accounts are created by the Administrator. Use the Login ID issued to you.
        </p>
      </div>
    </div>
  );
};
