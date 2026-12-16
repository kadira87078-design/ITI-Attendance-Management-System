import { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Pencil, Power, Trash2 } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { batchService } from '../../../services/batchService';
import { tradeService } from '../../../services/tradeService';
import { DataTable } from '../../../components/common/DataTable';
import { SearchBar } from '../../../components/common/SearchBar';
import { StatusPill } from '../../../components/common/StatusPill';
import { Modal } from '../../../components/common/Modal';
import { Button } from '../../../components/common/Button';
import { Input, Select } from '../../../components/common/Input';
import { Loader } from '../../../components/common/Loader';

const currentYear = new Date().getFullYear();
const emptyForm = {
  name: '',
  tradeId: '',
  academicYear: `${currentYear}-${currentYear + 1}`,
  status: 'Active'
};

export const BatchesPage = () => {
  const { can } = useAuth();
  const [batches, setBatches] = useState([]);
  const [trades, setTrades] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [tradeFilter, setTradeFilter] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [deactivateTarget, setDeactivateTarget] = useState(null);
  const [permanentTarget, setPermanentTarget] = useState(null);
  const [permanentConfirm, setPermanentConfirm] = useState('');
  const [permanentError, setPermanentError] = useState('');
  const [permanentBusy, setPermanentBusy] = useState(false);

  const canCreate = can('batch.create');
  const canEdit = can('batch.edit');
  const canPermanentDelete = can('batch.permanentDelete');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [batchList, tradeList] = await Promise.all([
        batchService.getBatches(),
        tradeService.getTrades()
      ]);
      setBatches(batchList);
      setTrades(tradeList);
    } catch (err) {
      setLoadError(err.message || 'Could not load batches.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const tradeById = useMemo(() => new Map(trades.map((trade) => [trade.code, trade])), [trades]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return batches.filter((batch) => {
      if (tradeFilter && batch.tradeId !== tradeFilter) return false;
      if (!q) return true;
      return `${batch.name} ${batch.id} ${batch.tradeId} ${batch.academicYear}`
        .toLowerCase()
        .includes(q);
    });
  }, [batches, search, tradeFilter]);

  const openCreate = () => {
    setEditing(null);
    setForm({ ...emptyForm, tradeId: trades[0]?.code || '' });
    setFormError('');
    setShowForm(true);
  };

  const openEdit = (batch) => {
    setEditing(batch.id);
    setForm({
      name: batch.name,
      tradeId: batch.tradeId || '',
      academicYear: batch.academicYear || '',
      status: batch.status || 'Active'
    });
    setFormError('');
    setShowForm(true);
  };

  const submitForm = async () => {
    setFormError('');
    setNotice('');
    if (!form.name.trim()) return setFormError('Batch name is required.');

    setSubmitting(true);
    try {
      if (editing) {
        const result = await batchService.updateBatch(editing, form);
        setNotice(result.notice || 'Batch updated.');
      } else {
        const result = await batchService.createBatch(form);
        setNotice(result.notice || 'Batch created.');
      }
      setShowForm(false);
      load();
    } catch (err) {
      setFormError(err.message || 'Could not save the batch.');
    } finally {
      setSubmitting(false);
    }
  };

  const confirmDeactivate = async () => {
    if (!deactivateTarget) return;
    setSubmitting(true);
    try {
      await batchService.deactivateBatch(deactivateTarget.id);
      setDeactivateTarget(null);
      setNotice(`Batch ${deactivateTarget.name} was deactivated.`);
      load();
    } catch (err) {
      setNotice(err.message || 'Could not deactivate the batch.');
    } finally {
      setSubmitting(false);
    }
  };

  const confirmPermanentDelete = async () => {
    if (!permanentTarget) return;
    setPermanentBusy(true);
    setPermanentError('');
    try {
      const result = await batchService.permanentDeleteBatch(permanentTarget.id, permanentConfirm.trim());
      setNotice(result.notice || `Batch ${permanentTarget.name} was permanently deleted.`);
      setPermanentTarget(null);
      setPermanentConfirm('');
      load();
    } catch (err) {
      // Backend reference blocks (failed-precondition) are shown verbatim.
      setPermanentError(err.message || 'Could not permanently delete the batch.');
    } finally {
      setPermanentBusy(false);
    }
  };

  const columns = [
    {
      key: 'name',
      label: 'Batch',
      sortable: true,
      render: (batch) => <span style={{ fontWeight: 600, color: 'var(--navy)' }}>{batch.name}</span>
    },
    {
      key: 'tradeId',
      label: 'Trade',
      sortable: true,
      render: (batch) => {
        const trade = tradeById.get(batch.tradeId);
        if (!batch.tradeId) return '—';
        return trade ? `${batch.tradeId} — ${trade.name}` : batch.tradeId;
      }
    },
    { key: 'academicYear', label: 'Academic year', sortable: true },
    {
      key: 'status',
      label: 'Status',
      sortable: true,
      render: (batch) => <StatusPill status={batch.status} />
    },
    ...(canEdit
      ? [
          {
            key: 'actions',
            label: 'Actions',
            render: (batch) => (
              <span className="row-actions">
                <button type="button" className="btn btn-sm" aria-label={`Edit ${batch.name}`} onClick={() => openEdit(batch)}>
                  <Pencil size={13} /> Edit
                </button>
                {batch.backendStatus !== 'INACTIVE' && (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    aria-label={`Deactivate ${batch.name}`}
                    onClick={() => setDeactivateTarget(batch)}
                  >
                    <Power size={13} /> Deactivate
                  </button>
                )}
                {canPermanentDelete && (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    aria-label={`Permanently delete ${batch.name}`}
                    onClick={() => {
                      setPermanentError('');
                      setPermanentConfirm('');
                      setPermanentTarget(batch);
                    }}
                  >
                    <Trash2 size={13} /> Delete permanently
                  </button>
                )}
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
          <h1>Batches</h1>
          <p>{batches.length} class batches · managed by the Principal</p>
        </div>
        {canCreate && (
          <Button variant="primary" onClick={openCreate}>
            <Plus size={15} /> Add batch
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
          {loadError}{' '}
          <button type="button" className="btn btn-sm" onClick={load} style={{ marginLeft: 8 }}>
            Retry
          </button>
        </div>
      )}

      <div className="filters">
        <div className="f-item search">
          <label htmlFor="batch-search">Search</label>
          <SearchBar value={search} onChange={setSearch} placeholder="Search by name or academic year…" />
        </div>
        <div className="f-item">
          <label htmlFor="batch-trade-filter">Trade</label>
          <select id="batch-trade-filter" className="input" value={tradeFilter} onChange={(e) => setTradeFilter(e.target.value)}>
            <option value="">All trades</option>
            {trades.map((trade) => (
              <option key={trade.code} value={trade.code}>
                {trade.code} — {trade.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="card">
        {loading ? (
          <Loader label="Loading batches…" />
        ) : (
          <DataTable columns={columns} rows={filtered} emptyMessage="No batches found" />
        )}
      </div>

      <Modal
        open={showForm}
        onClose={() => !submitting && setShowForm(false)}
        title={editing ? 'Edit batch' : 'Add batch'}
        footer={
          <>
            <Button onClick={() => setShowForm(false)} disabled={submitting}>Cancel</Button>
            <Button variant="primary" onClick={submitForm} disabled={submitting}>
              {submitting ? 'Saving…' : editing ? 'Save changes' : 'Add batch'}
            </Button>
          </>
        }
      >
        {formError && (
          <div className="error-banner" role="alert">
            {formError}
          </div>
        )}
        <Input
          label="Batch name"
          name="name"
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
          placeholder="e.g. Batch A 2026"
        />
        <div className="form-row">
          <Select
            label="Trade"
            name="tradeId"
            value={form.tradeId}
            onChange={(e) => setForm({ ...form, tradeId: e.target.value })}
          >
            <option value="">No trade</option>
            {trades.map((trade) => (
              <option key={trade.code} value={trade.code}>
                {trade.code} — {trade.name}
              </option>
            ))}
          </Select>
          <Input
            label="Academic year"
            name="academicYear"
            value={form.academicYear}
            onChange={(e) => setForm({ ...form, academicYear: e.target.value })}
            placeholder="e.g. 2026-2027"
          />
        </div>
        <Select label="Status" name="status" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
          <option>Active</option>
          <option>Inactive</option>
          <option>Suspended</option>
        </Select>
        {!editing && (
          <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: 0 }}>
            The backend derives the batch ID from the name (uppercase, spaces become underscores).
          </p>
        )}
      </Modal>

      <Modal
        open={!!deactivateTarget}
        onClose={() => !submitting && setDeactivateTarget(null)}
        title="Deactivate batch"
        footer={
          <>
            <Button onClick={() => setDeactivateTarget(null)} disabled={submitting}>Cancel</Button>
            <Button variant="danger" onClick={confirmDeactivate} disabled={submitting}>
              <Power size={14} style={{ verticalAlign: -2 }} /> {submitting ? 'Deactivating…' : 'Deactivate'}
            </Button>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          Deactivate <strong>{deactivateTarget?.name}</strong>? The batch and its students are kept,
          and the batch can be reactivated by editing its status.
        </p>
      </Modal>

      <Modal
        open={!!permanentTarget}
        onClose={() => !permanentBusy && setPermanentTarget(null)}
        title="Delete batch permanently"
        footer={
          <>
            <Button onClick={() => setPermanentTarget(null)} disabled={permanentBusy}>Cancel</Button>
            <Button
              variant="danger"
              onClick={confirmPermanentDelete}
              disabled={permanentBusy || permanentConfirm.trim() !== (permanentTarget?.id || '')}
            >
              <Trash2 size={14} style={{ verticalAlign: -2 }} /> {permanentBusy ? 'Deleting…' : 'Delete permanently'}
            </Button>
          </>
        }
      >
        <p style={{ margin: '0 0 12px' }}>
          This permanently deletes the batch <strong>{permanentTarget?.name}</strong> ({permanentTarget?.id}).
          This cannot be undone. If any student, teacher, assignment, request, or historical attendance
          record still references this batch, deletion will be blocked — deactivate the batch instead.
          Historical attendance is never deleted.
        </p>
        {permanentError && (
          <div className="error-banner" role="alert" style={{ marginBottom: 12 }}>{permanentError}</div>
        )}
        <Input
          label={`Type the batch ID (${permanentTarget?.id || ''}) to confirm`}
          name="permanentBatchConfirm"
          value={permanentConfirm}
          onChange={(e) => setPermanentConfirm(e.target.value)}
          placeholder={permanentTarget?.id || ''}
          autoComplete="off"
        />
      </Modal>
    </div>
  );
};
