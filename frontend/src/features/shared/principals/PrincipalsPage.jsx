import { useCallback, useEffect, useState } from 'react';
import { Pencil, Trash2, Copy } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { callFunction } from '../../../services/api';
import { DataTable } from '../../../components/common/DataTable';
import { StatusPill } from '../../../components/common/StatusPill';
import { Loader } from '../../../components/common/Loader';
import { Modal } from '../../../components/common/Modal';
import { Button } from '../../../components/common/Button';
import { PrincipalFormModal } from './PrincipalFormModal';

export const PrincipalsPage = () => {
  const { can } = useAuth();
  const [principals, setPrincipals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editingPrincipal, setEditingPrincipal] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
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
    setDeleteError('');
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteError('');
    setDeleteBusy(true);
    try {
      await callFunction('permanentDeletePrincipal', {
        principalUid: deleteTarget.uid,
        // Backend still verifies target UID/role server-side; the frontend
        // passes the selected record's identifier (no typing required).
        loginId: deleteTarget.loginId || deleteTarget.email || ''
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
          <button className="btn btn-sm" onClick={load} style={{ marginLeft: 8 }}>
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
              disabled={deleteBusy || !deleteTarget}
            >
              {deleteBusy ? 'Deleting…' : 'Delete permanently'}
            </Button>
          </>
        }
      >
        {deleteError && <div className="error-banner" role="alert">{deleteError}</div>}
        <p style={{ marginTop: 0 }}>
          This permanently deletes the principal account below, including the login. This cannot be undone. Historical approval and audit records are preserved.
        </p>
        <div className="kv-grid" style={{ marginBottom: 14 }}>
          <div className="kv"><div className="k">Record type</div><div className="v">Principal account</div></div>
          <div className="kv"><div className="k">Principal name</div><div className="v">{deleteTarget?.name || '—'}</div></div>
          <div className="kv"><div className="k">Login ID</div><div className="v">{deleteTarget?.loginId || deleteTarget?.email || '—'}</div></div>
          <div className="kv"><div className="k">Email</div><div className="v">{deleteTarget?.email || '—'}</div></div>
        </div>
      </Modal>
    </div>
  );
};
