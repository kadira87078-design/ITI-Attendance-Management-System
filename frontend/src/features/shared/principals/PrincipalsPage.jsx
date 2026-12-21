import { useCallback, useEffect, useState } from 'react';
import { Pencil, KeyRound, Trash2, Copy } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { callFunction } from '../../../services/api';
import { DataTable } from '../../../components/common/DataTable';
import { StatusPill } from '../../../components/common/StatusPill';
import { Loader } from '../../../components/common/Loader';
import { Modal } from '../../../components/common/Modal';
import { Button } from '../../../components/common/Button';
import { Input } from '../../../components/common/Input';
import { PrincipalFormModal } from './PrincipalFormModal';

const emptyCredentialForm = { password: '', confirmPassword: '' };

const buildPrincipalCredentialText = (credential) =>
  [
    `Name: ${credential?.name || ''}`,
    `Login ID: ${credential?.loginId || ''}`,
    `Password: ${credential?.password || ''}`
  ].join('\n');

export const PrincipalsPage = () => {
  const { can } = useAuth();
  const [principals, setPrincipals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editingPrincipal, setEditingPrincipal] = useState(null);
  const [credentialTarget, setCredentialTarget] = useState(null);
  const [credentialForm, setCredentialForm] = useState(emptyCredentialForm);
  const [credentialError, setCredentialError] = useState('');
  const [credentialBusy, setCredentialBusy] = useState(false);
  // Newly issued credential held only in component memory and cleared when
  // the dialog closes. Firebase Auth passwords are never readable back.
  const [issuedCredential, setIssuedCredential] = useState(null);
  const [copyState, setCopyState] = useState('idle');
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);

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

  const openEdit = (principal) => {
    setEditingPrincipal(principal);
    setShowForm(true);
  };

  const submitPrincipal = async (values) => {
    setNotice('');
    await callFunction('updatePrincipal', {
      principalUid: editingPrincipal.uid,
      name: values.name,
      status: values.status,
      phone: values.phone,
      email: values.email
    });
    setNotice('Principal updated.');
    load();
  };

  const copyEmail = async (principal) => {
    setNotice('');
    try {
      await navigator.clipboard.writeText(principal.email || '');
      setNotice(`Email copied for ${principal.name || principal.email}.`);
    } catch {
      setNotice(principal.email || 'No email on file for this principal.');
    }
  };

  const openDelete = (principal) => {
    setDeleteTarget(principal);
    setDeleteConfirm('');
    setDeleteError('');
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteError('');
    setDeleteBusy(true);
    try {
      await callFunction('permanentDeletePrincipal', {
        principalUid: deleteTarget.uid,
        loginId: deleteConfirm.trim()
      });
      setNotice(`Principal ${deleteTarget.name || deleteTarget.email} permanently deleted.`);
      setDeleteTarget(null);
      load();
    } catch (err) {
      setDeleteError(err.message || 'Could not delete this principal.');
    } finally {
      setDeleteBusy(false);
    }
  };

  const openCredential = (principal) => {
    setCredentialTarget(principal);
    setCredentialForm(emptyCredentialForm);
    setCredentialError('');
    setIssuedCredential(null);
    setCopyState('idle');
  };

  const closeCredential = () => {
    if (credentialBusy) return;
    setCredentialTarget(null);
    setCredentialForm(emptyCredentialForm);
    setCredentialError('');
    setIssuedCredential(null);
    setCopyState('idle');
  };

  const issueCredential = async () => {
    if (!credentialTarget) return;
    setCredentialError('');
    setCopyState('idle');
    const next = credentialForm.password;
    if (!next || next.length < 12) {
      setCredentialError('Password must be at least 12 characters.');
      return;
    }
    if (next !== credentialForm.confirmPassword) {
      setCredentialError('Passwords do not match.');
      return;
    }
    setCredentialBusy(true);
    try {
      await callFunction('adminResetPassword', {
        targetUid: credentialTarget.uid,
        newPassword: next
      });
      setIssuedCredential({
        name: credentialTarget.name || '',
        loginId: credentialTarget.loginId || credentialTarget.email || '',
        password: next
      });
      setCredentialForm(emptyCredentialForm);
      setNotice(`New credential issued for ${credentialTarget.name || credentialTarget.email}.`);
    } catch (err) {
      setCredentialError(err.message || 'Could not issue a new credential.');
    } finally {
      setCredentialBusy(false);
    }
  };

  const copyIssuedCredential = async () => {
    if (!issuedCredential) return;
    try {
      await navigator.clipboard.writeText(buildPrincipalCredentialText(issuedCredential));
      setCopyState('copied');
    } catch {
      setCopyState('failed');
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
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={`Get Credential for ${row.name}`}
                  onClick={() => openCredential(row)}
                >
                  <KeyRound size={13} /> Get Credential
                </button>
                <button type="button" className="btn btn-sm" aria-label={`Copy email for ${row.name}`} onClick={() => copyEmail(row)}>
                  <Copy size={13} /> Copy email
                </button>
                <button type="button" className="btn btn-sm btn-danger" aria-label={`Delete principal ${row.name}`} onClick={() => openDelete(row)}>
                  <Trash2 size={13} /> Delete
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
          <p>Read-only management accounts — {principals.length} principal(s) — Add principals from the Assign page</p>
        </div>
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
          <Loader label="Loading principals..." />
        ) : (
          <DataTable columns={columns} rows={principals} emptyMessage="No principal accounts found" />
        )}
      </div>

      <PrincipalFormModal
        open={showForm}
        mode="edit"
        principal={editingPrincipal}
        onClose={() => setShowForm(false)}
        onSubmit={submitPrincipal}
      />

      <Modal
        open={!!deleteTarget}
        onClose={() => !deleteBusy && setDeleteTarget(null)}
        title="Delete principal permanently"
        footer={
          <>
            <Button onClick={() => setDeleteTarget(null)} disabled={deleteBusy}>Cancel</Button>
            <Button
              variant="danger"
              onClick={confirmDelete}
              disabled={
                deleteBusy ||
                !deleteTarget ||
                deleteConfirm.trim().toLowerCase() !== String(deleteTarget.loginId || deleteTarget.email || '').trim().toLowerCase()
              }
            >
              {deleteBusy ? 'Deleting…' : 'Delete permanently'}
            </Button>
          </>
        }
      >
        {deleteError && <div className="error-banner" role="alert">{deleteError}</div>}
        <p style={{ marginTop: 0 }}>
          This permanently deletes the principal account below, including the login. This cannot be undone.
          Historical approval and audit records are preserved.
        </p>
        <div className="kv-grid" style={{ marginBottom: 14 }}>
          <div className="kv"><div className="k">Principal name</div><div className="v">{deleteTarget?.name || '—'}</div></div>
          <div className="kv"><div className="k">Login ID</div><div className="v">{deleteTarget?.loginId || deleteTarget?.email || '—'}</div></div>
          <div className="kv"><div className="k">Email</div><div className="v">{deleteTarget?.email || '—'}</div></div>
        </div>
        <Input
          label={`Type the Login ID (${deleteTarget?.loginId || deleteTarget?.email || ''}) to confirm`}
          name="principalDeleteConfirm"
          value={deleteConfirm}
          onChange={(e) => setDeleteConfirm(e.target.value)}
          placeholder="Login ID"
        />
      </Modal>

      <Modal
        open={!!credentialTarget}
        onClose={closeCredential}
        title="Get Credential"
        footer={
          issuedCredential ? (
            <>
              <Button onClick={copyIssuedCredential}>
                {copyState === 'copied' ? 'Copied' : 'Copy credential'}
              </Button>
              <Button variant="primary" onClick={closeCredential} disabled={credentialBusy}>
                Done
              </Button>
            </>
          ) : (
            <>
              <Button onClick={closeCredential} disabled={credentialBusy}>Cancel</Button>
              <Button variant="primary" onClick={issueCredential} disabled={credentialBusy}>
                {credentialBusy ? 'Issuing...' : 'Set password & show credential'}
              </Button>
            </>
          )
        }
      >
        {credentialTarget && !issuedCredential && (
          <div>
            <p style={{ marginTop: 0 }}>
              <strong>{credentialTarget.name || credentialTarget.email}</strong>
            </p>
            <p style={{ color: 'var(--muted)', fontSize: 13 }}>
              Existing passwords cannot be viewed or recovered. To issue a credential, set a new
              password for this Principal. The Login ID and the new password will be shown once
              and are not stored in Firestore or browser storage. This action is audited and
              restricted to ADMIN accounts.
            </p>
            <div className="kv-grid" style={{ marginBottom: 14 }}>
              <div className="kv"><div className="k">Login ID</div><div className="v">{credentialTarget.loginId || credentialTarget.email || '—'}</div></div>
              <div className="kv"><div className="k">Email</div><div className="v">{credentialTarget.email || '—'}</div></div>
            </div>
            {credentialError && <div className="error-banner" role="alert">{credentialError}</div>}
            <Input
              label="New password (min. 12 characters)"
              name="principalNewPassword"
              type="password"
              autoComplete="new-password"
              value={credentialForm.password}
              onChange={(e) => setCredentialForm({ ...credentialForm, password: e.target.value })}
            />
            <Input
              label="Confirm new password"
              name="principalConfirmPassword"
              type="password"
              autoComplete="new-password"
              value={credentialForm.confirmPassword}
              onChange={(e) => setCredentialForm({ ...credentialForm, confirmPassword: e.target.value })}
            />
          </div>
        )}
        {issuedCredential && (
          <div>
            <p style={{ marginTop: 0 }}>
              <strong>{issuedCredential.name}</strong> can now sign in with the Login ID and new
              password below.
            </p>
            <div
              style={{
                border: '1px solid var(--border, #d9dee7)',
                borderRadius: 10,
                padding: '12px 14px',
                display: 'grid',
                gap: 8
              }}
            >
              {[
                ['Name', issuedCredential.name],
                ['Login ID', issuedCredential.loginId],
                ['Password', issuedCredential.password]
              ].map(([label, value]) => (
                <div key={label} style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                  <span style={{ color: 'var(--muted)' }}>{label}</span>
                  <strong
                    style={{
                      textAlign: 'right',
                      wordBreak: 'break-all',
                      fontFamily: label === 'Password' || label === 'Login ID' ? 'monospace' : 'inherit'
                    }}
                  >
                    {value}
                  </strong>
                </div>
              ))}
            </div>
            <p style={{ color: '#b45309', fontSize: 12.5, marginBottom: 0 }}>
              This password is shown only once and is not stored in the database or in browser
              storage. Give these details to the Principal now; closing this dialog clears them
              from memory.
            </p>
            {copyState === 'copied' && (
              <p role="status" style={{ fontSize: 12.5, marginBottom: 0 }}>Copied to clipboard.</p>
            )}
            {copyState === 'failed' && (
              <p role="alert" style={{ fontSize: 12.5, marginBottom: 0 }}>
                Could not copy automatically. Select the text above and copy it manually.
              </p>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
};
