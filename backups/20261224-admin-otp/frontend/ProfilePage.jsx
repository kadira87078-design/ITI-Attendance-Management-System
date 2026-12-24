import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { KeyRound, UserRound } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { authService } from '../../auth/services/authService';
import { Avatar } from '../../../components/common/Avatar';
import { Button } from '../../../components/common/Button';
import { Input } from '../../../components/common/Input';
import { Modal } from '../../../components/common/Modal';
import { ROLE_LABEL } from '../../../constants/roles';
import { joiningDateDisplay } from '../../../utils/dateUtils';

export const ProfilePage = () => {
  const { user, can, refreshUser } = useAuth();
  const [showPw, setShowPw] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pwError, setPwError] = useState('');
  const [pwSuccess, setPwSuccess] = useState('');
  const [pwSaving, setPwSaving] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [nameSaving, setNameSaving] = useState(false);
  const [nameMessage, setNameMessage] = useState('');
  const [nameError, setNameError] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [contactSaving, setContactSaving] = useState(false);
  const [contactError, setContactError] = useState('');
  const [contactMessage, setContactMessage] = useState('');
  const [showEmailEdit, setShowEmailEdit] = useState(false);
  const [emailDraft, setEmailDraft] = useState('');
  const [emailError, setEmailError] = useState('');
  const [emailSaving, setEmailSaving] = useState(false);
  const [emailMessage, setEmailMessage] = useState('');

  useEffect(() => {
    setDisplayName(user?.name || '');
    setPhone(user?.phone || '');
    setAddress(user?.address || '');
  }, [user]);

  if (!user) return null;

  const isStudent = user.role === 'student';
  const isTeacher = user.role === 'teacher';
  const isAdmin = user.role === 'admin';
  const isPrincipal = user.role === 'principal';
  // Fix E: display-name self-editing is reserved for ADMIN/PRINCIPAL;
  // TEACHER/STUDENT names are managed by the Administrator.
  const canEditDisplayName = (isAdmin || isPrincipal) && can('profile.edit');
  // Fix F: students cannot edit their own contact details. Teachers and
  // ADMIN/PRINCIPAL may edit their own phone/home address via the trusted
  // backend callable (Fix A + C uniqueness enforcement).
  const canEditContact = (isAdmin || isPrincipal || isTeacher) && can('profile.edit');

  const submitPassword = async () => {
    setPwError('');
    setPwSuccess('');
    // Password changes are an Administrator self-service action here;
    // teachers/students receive resets from the Administrator instead.
    if (!isAdmin) return setPwError('Password changes are restricted to administrators.');
    if (!current) return setPwError('Enter your current password.');
    if (next.length < 6) return setPwError('New password must be at least 6 characters.');
    if (next !== confirm) return setPwError('New passwords do not match.');

    setPwSaving(true);
    try {
      await authService.changePassword(current, next);
      setPwSuccess('Password changed successfully.');
      setCurrent('');
      setNext('');
      setConfirm('');
    } catch (err) {
      setPwError(err.message || 'Could not change your password.');
    } finally {
      setPwSaving(false);
    }
  };

  const saveDisplayName = async () => {
    setNameError('');
    setNameMessage('');
    const value = displayName.trim();
    if (!value) return setNameError('Display name cannot be empty.');
    if (value === user.name) return;

    setNameSaving(true);
    try {
      await authService.updateDisplayName(value, user.role);
      await refreshUser();
      setNameMessage('Display name updated.');
    } catch (err) {
      setNameError(err.message || 'Could not update your display name.');
    } finally {
      setNameSaving(false);
    }
  };

  const saveOwnEmail = async () => {
    setEmailError('');
    setEmailMessage('');
    if (!isAdmin) return setEmailError('Only administrators can change their own email address here.');
    const value = emailDraft.trim();
    if (!value) return setEmailError('Enter your new email address.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      return setEmailError('Enter a valid email address.');
    }
    setEmailSaving(true);
    try {
      await authService.updateOwnEmail(value, user.role);
      await refreshUser();
      setShowEmailEdit(false);
      setEmailMessage('Email updated successfully.');
    } catch (err) {
      setEmailError(err.message || 'Could not update your email address.');
    } finally {
      setEmailSaving(false);
    }
  };

  const saveContact = async () => {
    if (!canEditContact) return;
    setContactError('');
    setContactMessage('');
    // Send only changed fields: an unchanged (possibly legacy-format) phone
    // must never block an address-only save, and an untouched phone must
    // never be cleared because the address was edited.
    const payload = {};
    if (phone.trim() !== String(user.phone || '').trim()) payload.phone = phone.trim();
    if (address.trim() !== String(user.address || '').trim()) payload.address = address.trim();
    if (!Object.keys(payload).length) {
      setContactMessage('No changes to save.');
      return;
    }
    setContactSaving(true);
    try {
      await authService.updateOwnProfileFields(payload, user.role);
      await refreshUser();
      setContactMessage('Contact details updated.');
    } catch (err) {
      setContactError(err.message || 'Could not update your contact details.');
    } finally {
      setContactSaving(false);
    }
  };

  const contactUnchanged =
    phone.trim() === String(user.phone || '').trim() &&
    address.trim() === String(user.address || '').trim();

  return (
    <div>
      <div className="page-head">
        <h1>My Profile</h1>
        <p>Your account details for the Lalji Mehrotra Technical Institute Attendance System</p>
      </div>

      <div className="card" style={{ padding: '24px 26px', marginBottom: 16 }}>
        <div style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap' }}>
          <Avatar name={user.name} size="lg" />
          <div style={{ flex: 1, minWidth: 220 }}>
            <h2 style={{ margin: '0 0 4px', color: 'var(--navy)' }}>{user.name}</h2>
            <p style={{ margin: 0, color: 'var(--muted)' }}>
              {ROLE_LABEL[user.role] || user.role}
              {user.email ? ` · ${user.email}` : ''}
            </p>
            <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <span className="pill pill-role" style={{ textTransform: 'capitalize' }}>{user.role}</span>
              <span className="pill pill-present">{user.status || 'Active'}</span>
              {isStudent && <Link className="btn btn-sm" to={`/students/${user.studentId}`}>View my attendance</Link>}
            </div>
          </div>
          {isAdmin && can('profile.edit') && (
            <Button onClick={() => { setShowPw(true); setPwError(''); setPwSuccess(''); }}>
              <KeyRound size={15} /> Change password
            </Button>
          )}
        </div>

        {canEditDisplayName && (
          <div style={{ marginTop: 22, maxWidth: 520 }}>
            <div className="form-row" style={{ alignItems: 'end' }}>
              <Input label="Display name" name="displayName" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
              <Button onClick={saveDisplayName} disabled={nameSaving || displayName.trim() === user.name}>
                {nameSaving ? 'Saving...' : 'Save name'}
              </Button>
            </div>
            {nameError && <div className="error-banner" role="alert" style={{ marginTop: 10 }}>{nameError}</div>}
            {nameMessage && (
              <div className="error-banner" role="status" style={{ marginTop: 10, background: '#e6f7ef', borderColor: '#bfe6d2', color: '#138454' }}>
                {nameMessage}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="card" style={{ padding: '24px 26px', marginBottom: 16 }}>
        <h3 className="section-title">Contact details</h3>
        {canEditContact ? (
          <>
            <p className="section-sub">
              You can update your own phone number and home address. Role, trade and account status are managed by the Administrator.
            </p>
            <div style={{ marginTop: 14, maxWidth: 640, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="form-row">
                <Input label="Phone" name="phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Phone number" />
                <Input label="Home address" name="address" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Home address" />
              </div>
              <div>
                <Button onClick={saveContact} disabled={contactSaving || contactUnchanged}>
                  {contactSaving ? 'Saving...' : 'Save contact details'}
                </Button>
              </div>
              {contactError && <div className="error-banner" role="alert">{contactError}</div>}
              {contactMessage && (
                <div className="error-banner" role="status" style={{ background: '#e6f7ef', borderColor: '#bfe6d2', color: '#138454' }}>
                  {contactMessage}
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            <p className="section-sub">
              Your contact details cannot be edited directly. Please contact your administrator for assistance.
            </p>
            <div className="kv-grid" style={{ marginTop: 14 }}>
              <div className="kv"><div className="k">Phone</div><div className="v">{user.phone || '—'}</div></div>
              <div className="kv"><div className="k">Home address</div><div className="v">{user.address || '—'}</div></div>
              {isStudent && (
                <>
                  <div className="kv"><div className="k">Date of birth</div><div className="v">{user.dateOfBirth || '—'}</div></div>
                  <div className="kv"><div className="k">Parent/Guardian phone</div><div className="v">{user.parentGuardianPhone || '—'}</div></div>
                </>
              )}
            </div>
          </>
        )}
      </div>

      <div className="card" style={{ padding: '22px 24px' }}>
        <h3 className="section-title"><UserRound size={16} style={{ verticalAlign: -2 }} /> Account details</h3>
        <div className="kv-grid" style={{ marginTop: 14 }}>
          <div className="kv">
            <div className="k">Email</div>
            <div className="v">
              {user.email || '—'}
              {isAdmin && can('profile.edit') && (
                <Button
                  onClick={() => { setEmailDraft(user.email || ''); setEmailError(''); setShowEmailEdit(true); }}
                  style={{ marginLeft: 8 }}
                >
                  Edit email
                </Button>
              )}
            </div>
          </div>
          {!(isAdmin || isPrincipal) && (
            <div className="kv"><div className="k">Username</div><div className="v">{user.username || '—'}</div></div>
          )}
          <div className="kv"><div className="k">Role</div><div className="v" style={{ textTransform: 'capitalize' }}>{user.role}</div></div>
          <div className="kv"><div className="k">Account status</div><div className="v">{user.status || 'Active'}</div></div>
          {isStudent && (
            <>
              <div className="kv"><div className="k">Roll number</div><div className="v">{user.rollNumber || '—'}</div></div>
              <div className="kv"><div className="k">Trade</div><div className="v">{user.tradeId || '—'}</div></div>
              <div className="kv"><div className="k">Login ID</div><div className="v">{user.loginId || '—'}</div></div>
            </>
          )}
          {isTeacher && (
            <>
              <div className="kv"><div className="k">Teacher ID</div><div className="v">{user.displayTeacherId || '—'}</div></div>
              <div className="kv"><div className="k">Joining date</div><div className="v">{joiningDateDisplay(user) || '—'}</div></div>
              <div className="kv"><div className="k">Login ID</div><div className="v">{user.loginId || '—'}</div></div>
              <div className="kv"><div className="k">Primary trade</div><div className="v">{user.tradeId || '—'}</div></div>
            </>
          )}
          {(user.role === 'principal' || user.role === 'admin') && (
            <div className="kv"><div className="k">Institute</div><div className="v">Lalji Mehrotra Technical Institute</div></div>
          )}
        </div>
      </div>

      {emailMessage && (
        <div className="error-banner" role="status" style={{ marginTop: 12, background: '#e6f7ef', borderColor: '#bfe6d2', color: '#138454' }}>{emailMessage}</div>
      )}

      <Modal open={showEmailEdit} onClose={() => !emailSaving && setShowEmailEdit(false)} title="Change email"
        footer={
          <>
            <Button onClick={() => setShowEmailEdit(false)} disabled={emailSaving}>Cancel</Button>
            <Button variant="primary" onClick={saveOwnEmail} disabled={emailSaving}>
              {emailSaving ? 'Saving…' : 'Save email'}
            </Button>
          </>
        }>
        {emailError && <div className="error-banner" role="alert">{emailError}</div>}
        <p style={{ color: 'var(--muted)', fontSize: 13, marginTop: 0 }}>
          Your sign-in email will be updated in Firebase Authentication and your profile. Use the new email the next time you sign in.
        </p>
        <Input label="New email" name="ownEmail" type="email" autoComplete="email" value={emailDraft} onChange={(e) => setEmailDraft(e.target.value)} placeholder="name@institute.edu" />
      </Modal>

      <Modal open={showPw} onClose={() => setShowPw(false)} title="Change password"
        footer={
          <>
            <Button onClick={() => setShowPw(false)}>Cancel</Button>
            <Button variant="primary" onClick={submitPassword} disabled={pwSaving}>
              {pwSaving ? 'Changing…' : 'Change password'}
            </Button>
          </>
        }>
        {pwError && <div className="error-banner" role="alert">{pwError}</div>}
        {pwSuccess && <div className="error-banner" style={{ background: '#e6f7ef', borderColor: '#bfe6d2', color: '#138454' }} role="status">{pwSuccess}</div>}
        <Input label="Current password" name="currentPassword" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        <Input label="New password" name="newPassword" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        <Input label="Confirm new password" name="confirmPassword" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </Modal>
    </div>
  );
};
