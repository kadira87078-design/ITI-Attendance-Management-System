import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { callFunction } from '../../../services/api';
import { Button } from '../../../components/common/Button';
import { Input } from '../../../components/common/Input';
import { Loader } from '../../../components/common/Loader';

export const Login = () => {
  const { user, login, initializing, sessionError, setSessionError } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [loading, setLoading] = useState(false);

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
    if (!email.trim()) errs.email = 'Email or username is required';
    if (!password) errs.password = 'Password is required';
    setFieldErrors(errs);
    if (Object.keys(errs).length) return;

    setError('');
    setSessionError?.('');
    setLoading(true);
    try {
      const identifier = email.trim();
      let loginEmail = identifier;
      // Login IDs (ROLL+TRADE@LMIT, TRADE@JOINING_YEAR) are not email
      // addresses: resolve them through the trusted backend first.
      if (!identifier.includes('@') || /@(lmit|\d{4})$/i.test(identifier)) {
        // Username login: resolve via the trusted backend. Any failure
        // shows the same generic message as a wrong password so account
        // existence is not revealed.
        try {
          const resolved = await callFunction('resolveUsername', { username: identifier });
          loginEmail = resolved.email;
        } catch {
          setError('Invalid email or password. Please try again.');
          return;
        }
      }
      await login(loginEmail, password);
      navigate('/dashboard', { replace: true });
    } catch (err) {
      setError(err.message || 'Invalid email or password.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-page">
      <div className="card login-card">
        <img className="logo" src="/assets/logo.png" alt="Lalji Mehrotra Technical Institute logo" />
        <h1>Lalji Mehrotra Technical Institute Attendance System</h1>
        <p className="login-sub">Sign in with your Login ID, email address or username</p>

        {error && (
          <div className="error-banner" role="alert">
            {error}
          </div>
        )}

        <form onSubmit={submit} noValidate>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
            <Input
              label="Email or username"
              name="email"
              type="text"
              autoComplete="username"
              placeholder="e.g. principal@iti.edu or your username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              error={fieldErrors.email}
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
          <Link to="/forgot-password">Forgot password?</Link>
        </div>

        <p style={{ margin: '14px 0 0', color: 'var(--muted)', fontSize: 12.5, textAlign: 'center' }}>
          Accounts are created by the Principal. Use the email address or username issued to you.
        </p>
      </div>
    </div>
  );
};
