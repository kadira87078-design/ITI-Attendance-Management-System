import { useEffect, useState } from 'react';
import { Modal } from '../../../components/common/Modal';
import { Button } from '../../../components/common/Button';
import { Input, Select } from '../../../components/common/Input';
import { isValidPhoneInput, PHONE_REQUIRED_MESSAGE, PHONE_INVALID_MESSAGE } from '../../../utils/phone';

const emptyForm = { name: '', email: '', loginId: '', password: '', confirmPassword: '', status: 'ACTIVE', phone: '' };

/**
 * Create/Edit principal modal shared by the Principals page (edit only)
 * and the Assign page (create only). onSubmit(values) must resolve on
 * success (the modal then closes) and reject/throw on failure.
 */
export const PrincipalFormModal = ({ open, mode = 'create', principal = null, onClose, onSubmit }) => {
  const editing = mode === 'edit';
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm(
      editing
        ? {
            name: principal?.name || '',
            email: principal?.email || '',
            loginId: principal?.loginId || '',
            password: '',
            confirmPassword: '',
            status: principal?.status || 'ACTIVE',
            phone: principal?.phone || ''
          }
        : emptyForm
    );
    setError('');
  }, [open, mode, editing, principal]);

  const submit = async () => {
    setError('');
    if (!form.name.trim()) return setError('Full name is required.');
    if (!form.email.trim()) return setError('Email (Login ID) is required.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      return setError('Enter a valid email address.');
    }
    // Custom Login ID (creation only): Admin-supplied, distinctive, in the
    // existing @LMIT format. Never auto-generated; the backend re-validates
    // and enforces uniqueness.
    if (!editing) {
      const loginId = form.loginId.trim().toUpperCase();
      if (!loginId) return setError('Login ID is required. Enter a custom Login ID (for example HEADLMIT2026@LMIT).');
      if (/^PRINCIPAL\d{3}@LMIT$/.test(loginId)) {
        return setError('Login ID must be distinctive; predictable sequential IDs (for example PRINCIPAL001@LMIT) are not allowed.');
      }
      if (!/^[A-Z0-9][A-Z0-9._-]{5,40}@LMIT$/.test(loginId)) {
        return setError('Login ID must be 6-41 characters before @LMIT, contain only letters, numbers, dot, underscore or hyphen, and end with @LMIT.');
      }
    }
    if (!editing) {
      if (!form.password || form.password.length < 12) {
        return setError('Password must be at least 12 characters.');
      }
      if (form.password !== form.confirmPassword) return setError('Passwords do not match.');
    }
    // Phase 2: phone required for new principal registrations; optional on
    // edit (legacy principals may have none) but validated when supplied.
    if (!editing && !form.phone.trim()) return setError(PHONE_REQUIRED_MESSAGE);
    if (form.phone.trim() && !isValidPhoneInput(form.phone)) {
      return setError(PHONE_INVALID_MESSAGE);
    }
    setSubmitting(true);
    try {
      await onSubmit({
        name: form.name.trim(),
        email: form.email.trim(),
        loginId: editing ? undefined : form.loginId.trim().toUpperCase(),
        password: form.password,
        confirmPassword: form.confirmPassword,
        status: form.status,
        phone: form.phone.trim()
      });
      onClose?.();
    } catch (err) {
      setError(err.message || 'Could not save principal.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => !submitting && onClose?.()}
      title={editing ? 'Edit Principal' : 'Add Principal'}
      footer={
        <>
          <Button onClick={() => onClose?.()} disabled={submitting}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={submitting}>
            {submitting ? 'Saving…' : editing ? 'Save changes' : 'Create Principal'}
          </Button>
        </>
      }
    >
      {error && <div className="error-banner" role="alert">{error}</div>}
      <Input label="Full name" name="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Principal name" />
      <Input label={editing ? 'Phone' : 'Phone *'} name="phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="Phone number" />
      <Input label={editing ? 'Email (ADMIN only)' : 'Email (Login ID)'} name="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="principal@institute.edu" />
      {editing ? (
        <Input label="Login ID" name="loginId" value={form.loginId} disabled placeholder="Assigned at creation" />
      ) : (
        <Input label="Login ID (custom) *" name="loginId" value={form.loginId} onChange={(e) => setForm({ ...form, loginId: e.target.value })} placeholder="for example HEADLMIT2026@LMIT" autoComplete="off" />
      )}
      {!editing && (
        <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: '0 0 10px' }}>
          Choose a distinctive Login ID ending with @LMIT. It must be unique and cannot be a predictable sequential ID.
        </p>
      )}
      {!editing && (
        <>
          <div className="form-row">
            <Input label="Password (min. 12 characters)" name="password" type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            <Input label="Confirm password" name="confirmPassword" type="password" value={form.confirmPassword} onChange={(e) => setForm({ ...form, confirmPassword: e.target.value })} />
          </div>
        </>
      )}
      <Select label="Account status" name="status" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
        <option value="ACTIVE">Active</option>
        <option value="INACTIVE">Inactive</option>
        <option value="SUSPENDED">Suspended</option>
      </Select>
    </Modal>
  );
};
