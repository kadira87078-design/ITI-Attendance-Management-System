import { useEffect, useState } from 'react';
import { Modal } from '../../../components/common/Modal';
import { Button } from '../../../components/common/Button';
import { Input, Select } from '../../../components/common/Input';

const emptyForm = { name: '', email: '', password: '', confirmPassword: '', status: 'ACTIVE' };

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
            password: '',
            confirmPassword: '',
            status: principal?.status || 'ACTIVE'
          }
        : emptyForm
    );
    setError('');
  }, [open, mode, editing, principal]);

  const submit = async () => {
    setError('');
    if (!form.name.trim()) return setError('Full name is required.');
    if (!editing) {
      if (!form.email.trim()) return setError('Email (Login ID) is required.');
      if (!form.password || form.password.length < 12) {
        return setError('Password must be at least 12 characters.');
      }
      if (form.password !== form.confirmPassword) return setError('Passwords do not match.');
    }
    setSubmitting(true);
    try {
      await onSubmit({
        name: form.name.trim(),
        email: form.email.trim(),
        password: form.password,
        confirmPassword: form.confirmPassword,
        status: form.status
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
      {!editing && (
        <>
          <Input label="Email (Login ID)" name="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="principal@institute.edu" />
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
