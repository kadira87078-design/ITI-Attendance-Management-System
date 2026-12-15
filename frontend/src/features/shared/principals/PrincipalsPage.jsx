import { useCallback, useEffect, useState } from 'react';
import { Plus, Pencil, KeyRound } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { callFunction } from '../../../services/api';
import { DataTable } from '../../../components/common/DataTable';
import { StatusPill } from '../../../components/common/StatusPill';
import { Modal } from '../../../components/common/Modal';
import { Button } from '../../../components/common/Button';
import { Input, Select } from '../../../components/common/Input';
import { Loader } from '../../../components/common/Loader';

const emptyForm = { name: '', email: '', password: '', confirmPassword: '', status: 'ACTIVE' };

export const PrincipalsPage = () => {
  const { can } = useAuth();
  const [principals, setPrincipals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const canManage = can('principal.manage');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const data = await callFunction('listPrincipals', {});
      setPrincipals(data.principals || []);
    } catch (err) {
      setLoadError(err.message || 'Could not load principals.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    setForm(emptyForm);
    setError('');
    setShowForm(true);
  };

  const openEdit = (principal) => {
    setEditing(principal.uid);
    setForm({
      name: principal.name || '',
      email: principal.email || '',
      password: '',
      confirmPassword: '',
      status: principal.status || 'ACTIVE'
    });
    setError('');
    setShowForm(true);
  };

  const submit = async () => {
    setError('');
    setNotice('');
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
      if (editing) {
        await callFunction('updatePrincipal', {
          principalUid: editing,
          name: form.name.trim(),
          status: form.status
        });
        setNotice('Principal updated.');
      } else {
        await callFunction('createPrincipal', {
          name: form.name.trim(),
          email: form.email.trim(),
          password: form.password,
          confirmPassword: form.confirmPassword,
          status: form.status
        });
        setNotice('Principal account created. Share the Login ID and password securely.');
      }
      setShowForm(false);
      load();
    } catch (err) {
      setError(err.message || 'Could not save principal.');
    } finally {
      setSubmitting(false);
    }
  };

  const resetPassword = async (principal) => {
    const next = window.prompt(`New password for ${principal.name || principal.email} (min. 12 characters):`);
    if (!next) return;
    if (next.length < 12) {
      setNotice('Password must be at least 12 characters; nothing was changed.');
      return;
    }
    try {
      await callFunction('adminResetPassword', { targetUid: principal.uid, newPassword: next });
      setNotice(`Password reset for ${principal.name || principal.email}.`);
    } catch (err) {
      setNotice(err.message || 'Could not reset password.');
    }
  };

  const columns = [
    {
      key: 'name',
      label: 'Principal',
      sortable: true,
      render: (row) => <span style={{ fontWeight: 600, color: 'var(--navy)' }}>{row.name}</span>
    },
    { key: 'loginId', label: 'Login ID', sortable: true },
    { key: 'email', label: 'Email', sortable: true },
    {
      key: 'status',
      label: 'Account',
      sortable: true,
      render: (row) => <StatusPill status={row.status || 'Active'} />
    },
    ...(canManage
      ? [
          {
            key: 'actions',
            label: 'Actions',
            render: (row) => (
              <span className="row-actions" onClick={(e) => e.stopPropagation()}>
                <button type="button" className="btn btn-sm" aria-label={`Edit ${row.name}`} onClick={() => openEdit(row)}>
                  <Pencil size={13} /> Edit
                </button>
                <button type="button" className="btn btn-sm" aria-label={`Reset password for ${row.name}`} onClick={() => resetPassword(row)}>
                  <KeyRound size={13} /> Reset password
                </button>
              </span>
            )
          }
        ]
      : [])
  ];

  return (
    <div>
      <div className="page-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1>Principals</h1>
          <p>Read-only management accounts · {principals.length} principal(s)</p>
        </div>
        {canManage && (
          <Button variant="primary" onClick={openCreate}>
            <Plus size={15} /> Add Principal
          </Button>
        )}
      </div>

      {notice && (
        <div className="error-banner" role="status" style={{ background: '#e6f7ef', borderColor: '#bfe6d2', color: '#138454' }}>
          {notice}
        </div>
      )}
      {loadError && (
        <div className="error-banner" role="alert">
          {loadError}
          <button type="button" className="btn btn-sm" onClick={load} style={{ marginLeft: 8 }}>
            Retry
          </button>
        </div>
      )}
      <div className="card">
        {loading ? (
          <Loader label="Loading principals…" />
        ) : (
          <DataTable columns={columns} rows={principals} emptyMessage="No principal accounts found" />
        )}
      </div>

      <Modal
        open={showForm}
        onClose={() => !submitting && setShowForm(false)}
        title={editing ? 'Edit Principal' : 'Add Principal'}
        footer={
          <>
            <Button onClick={() => setShowForm(false)} disabled={submitting}>Cancel</Button>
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
    </div>
  );
};
