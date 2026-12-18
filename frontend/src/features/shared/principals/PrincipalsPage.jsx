import { useCallback, useEffect, useState } from 'react';
import { Pencil, KeyRound } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { callFunction } from '../../../services/api';
import { DataTable } from '../../../components/common/DataTable';
import { StatusPill } from '../../../components/common/StatusPill';
import { Loader } from '../../../components/common/Loader';
import { PrincipalFormModal } from './PrincipalFormModal';

export const PrincipalsPage = () => {
  const { can } = useAuth();
  const [principals, setPrincipals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editingPrincipal, setEditingPrincipal] = useState(null);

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
      status: values.status
    });
    setNotice('Principal updated.');
    load();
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
          <p>Read-only management accounts · {principals.length} principal(s) · Add principals from the Assign page</p>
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
          <Loader label="Loading principals…" />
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
    </div>
  );
};
