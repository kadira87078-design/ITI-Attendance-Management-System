import { useEffect, useState } from 'react';
import { Modal } from '../../../components/common/Modal';
import { Button } from '../../../components/common/Button';
import { Input, Select } from '../../../components/common/Input';
import {
  parseDDMMYYYY,
  joiningDateDisplay,
  yearFromCanonicalDate
} from '../../../utils/dateUtils';
import { isValidPhoneInput, PHONE_REQUIRED_MESSAGE, PHONE_INVALID_MESSAGE } from '../../../utils/phone';

/**
 * Create/Edit teacher modal shared by the Teachers page (edit only) and
 * the Assign page (create only). Joining date is entered/displayed as
 * DD-MM-YYYY and submitted in the backend's canonical YYYY-MM-DD form.
 * onSubmit(values) must resolve on success (the modal then closes) and
 * reject/throw on failure (the modal stays open showing the error).
 */
export const TeacherFormModal = ({
  open,
  mode = 'create',
  teacher = null,
  trades = [],
  tradesLoading = false,
  tradesLoaded = false,
  tradesError = '',
  onClose,
  onSubmit
}) => {
  const editing = mode === 'edit';
  const [form, setForm] = useState({ name: '', joiningDate: '', tradeId: '', status: 'Active', phone: '', email: '' });
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm({
      name: teacher?.name || '',
      joiningDate: teacher ? joiningDateDisplay(teacher) : '',
      tradeId: teacher?.tradeId || '',
      status: teacher?.status || 'Active',
      phone: teacher?.phone || '',
      email: teacher?.email || ''
    });
    setError('');
  }, [open, teacher, mode]);

  const parsedJoiningDate = parseDDMMYYYY(form.joiningDate);
  const joiningYear = parsedJoiningDate ? yearFromCanonicalDate(parsedJoiningDate) : null;

  const submit = async () => {
    setError('');
    if (!form.name.trim()) return setError('Full name is required.');
    if (!editing && !form.tradeId) {
      return setError('Trade is required to generate the teacher Login ID ({Trade}{DDMMYYYY}@LMIT).');
    }
    if (!editing && !parsedJoiningDate) {
      return setError('A valid joining date (DD-MM-YYYY, e.g. 15-07-2022) is required to generate the teacher Login ID.');
    }
    if (editing && form.joiningDate.trim() && !parsedJoiningDate) {
      return setError('Joining date must be a valid date in DD-MM-YYYY format (e.g. 15-07-2022).');
    }
    // Phase 2: phone required for new teacher registrations; optional on
    // edit (legacy teachers may have none) but validated when supplied.
    if (!editing && !form.phone.trim()) return setError(PHONE_REQUIRED_MESSAGE);
    if (form.phone.trim() && !isValidPhoneInput(form.phone)) {
      return setError(PHONE_INVALID_MESSAGE);
    }
    // Phase 7 Correction: email is entered manually (never used for login; Login ID
    // {Trade}{DDMMYYYY}@LMIT is used instead). Email is required for the Auth account
    // but is not the login identifier.
    if (!form.email.trim()) return setError('Email is required for the Auth account.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      return setError('Enter a valid email address.');
    }
    setSubmitting(true);
    try {
      await onSubmit({
        name: form.name.trim(),
        joiningDate: parsedJoiningDate || '',
        tradeId: form.tradeId,
        status: form.status,
        phone: form.phone.trim(),
        email: form.email.trim()
      });
      onClose?.();
    } catch (err) {
      setError(err.message || 'Could not save the teacher.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => !submitting && onClose?.()}
      title={editing ? 'Edit teacher' : 'Add Teacher'}
      footer={
        <>
          <Button onClick={() => onClose?.()} disabled={submitting}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={submitting || tradesLoading}>
            {submitting ? 'Saving…' : editing ? 'Save changes' : 'Create teacher'}
          </Button>
        </>
      }
    >
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      <Input
        label="Full name"
        name="name"
        value={form.name}
        disabled={editing}
        onChange={(e) => setForm({ ...form, name: e.target.value })}
        placeholder="Teacher name"
      />
      <Input
        label="Joining date (DD-MM-YYYY)"
        name="joiningDate"
        value={form.joiningDate}
        onChange={(e) => setForm({ ...form, joiningDate: e.target.value })}
        placeholder="e.g. 15-07-2022"
        autoComplete="off"
      />
      <Input
        label={editing ? 'Phone' : 'Phone *'}
        name="phone"
        value={form.phone}
        onChange={(e) => setForm({ ...form, phone: e.target.value })}
        placeholder="Phone number"
      />
      <Input
        label={editing ? 'Email (ADMIN only)' : 'Email *'}
        name="email"
        value={form.email}
        onChange={(e) => setForm({ ...form, email: e.target.value })}
        placeholder="Teacher email address"
      />
      {form.tradeId && parsedJoiningDate && (
        <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: '0 0 10px' }}>
          Login ID will be <strong>{`${form.tradeId.toUpperCase()}${parsedJoiningDate.slice(8, 10)}${parsedJoiningDate.slice(5, 7)}${parsedJoiningDate.slice(0, 4)}@LMIT`}</strong> ·
          initial password policy: <strong>teacher</strong>
        </p>
      )}
      <div className="form-row">
        <Select
          label="Primary trade"
          name="tradeId"
          value={form.tradeId}
          onChange={(e) => setForm({ ...form, tradeId: e.target.value })}
        >
          <option value="">{tradesLoading ? 'Loading trades…' : 'No trade'}</option>
          {trades.map((trade) => (
            <option key={trade.code} value={trade.code}>
              {trade.code} — {trade.name}
            </option>
          ))}
        </Select>
        {tradesLoading && (
          <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: '6px 0 0' }}>Loading trades…</p>
        )}
        {!tradesLoading && tradesError && (
          <p style={{ color: '#b42318', fontSize: 12.5, margin: '6px 0 0' }}>
            Trades could not be loaded: {tradesError} Close and reopen this form to retry.
          </p>
        )}
        {!tradesLoading && !tradesError && tradesLoaded && !trades.length && (
          <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: '6px 0 0' }}>
            No trades available yet. Add a trade first.
          </p>
        )}
        <Select label="Status" name="status" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
          <option>Active</option>
          <option>Inactive</option>
          <option>Suspended</option>
        </Select>
      </div>
      {editing ? (
        <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: 0 }}>
          Use the Assign page to manage this teacher&apos;s trade assignments.
        </p>
      ) : (
        <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: 0 }}>
          Login ID is generated as {`{Trade}{DDMMYYYY}@LMIT`} (joining date) with initial
          password policy "teacher". One Login ID per trade + joining date — duplicates are
          rejected by the login_id_registry. Email is stored in the Auth account profile
          but is not used for login.
        </p>
      )}
    </Modal>
  );
};
