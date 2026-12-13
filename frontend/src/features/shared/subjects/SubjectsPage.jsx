import { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Pencil, Power } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { batchService } from '../../../services/batchService';
import { subjectService } from '../../../services/subjectService';
import { tradeService } from '../../../services/tradeService';
import { DataTable } from '../../../components/common/DataTable';
import { SearchBar } from '../../../components/common/SearchBar';
import { StatusPill } from '../../../components/common/StatusPill';
import { Modal } from '../../../components/common/Modal';
import { Button } from '../../../components/common/Button';
import { Input, Select } from '../../../components/common/Input';
import { Loader } from '../../../components/common/Loader';

const emptyForm = {
  code: '',
  name: '',
  tradeId: '',
  classBatchId: '',
  level: 'General',
  status: 'Active'
};

export const SubjectsPage = () => {
  const { can } = useAuth();
  const [subjects, setSubjects] = useState([]);
  const [trades, setTrades] = useState([]);
  const [batches, setBatches] = useState([]);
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

  const canCreate = can('subject.create');
  const canEdit = can('subject.edit');
  const canDelete = can('subject.delete');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [subjectList, tradeList, batchList] = await Promise.all([
        subjectService.getSubjects(),
        tradeService.getTrades(),
        batchService.getBatches()
      ]);
      setSubjects(subjectList);
      setTrades(tradeList);
      setBatches(batchList);
    } catch (err) {
      setLoadError(err.message || 'Could not load subjects. Students cannot list subjects.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const tradeById = useMemo(() => new Map(trades.map((trade) => [trade.code, trade])), [trades]);
  const batchById = useMemo(() => new Map(batches.map((batch) => [batch.id, batch])), [batches]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return subjects.filter((subject) => {
      if (tradeFilter && subject.tradeId !== tradeFilter) return false;
      if (!q) return true;
      return `${subject.code} ${subject.name} ${subject.tradeId} ${subject.level}`
        .toLowerCase()
        .includes(q);
    });
  }, [subjects, search, tradeFilter]);

  const batchOptions = useMemo(
    () =>
      batches.filter(
        (batch) => !batch.tradeId || !form.tradeId || batch.tradeId === form.tradeId
      ),
    [batches, form.tradeId]
  );

  const openCreate = () => {
    setEditing(null);
    setForm({ ...emptyForm, tradeId: trades[0]?.code || '' });
    setFormError('');
    setShowForm(true);
  };

  const openEdit = (subject) => {
    setEditing(subject.id);
    setForm({
      code: subject.code,
      name: subject.name,
      tradeId: subject.tradeId || '',
      classBatchId: subject.classBatchId || '',
      level: subject.level || 'General',
      status: subject.status || 'Active'
    });
    setFormError('');
    setShowForm(true);
  };

  const submitForm = async () => {
    setFormError('');
    setNotice('');
    if (!editing && !form.code.trim()) return setFormError('Subject code is required.');
    if (!form.name.trim()) return setFormError('Subject name is required.');
    if (!form.tradeId) return setFormError('Select the trade this subject belongs to.');

    setSubmitting(true);
    try {
      if (editing) {
        const result = await subjectService.updateSubject(editing, form);
        setNotice(result.notice || 'Subject updated.');
      } else {
        const result = await subjectService.createSubject(form);
        setNotice(result.notice || 'Subject created.');
      }
      setShowForm(false);
      load();
    } catch (err) {
      setFormError(err.message || 'Could not save the subject.');
    } finally {
      setSubmitting(false);
    }
  };

  const confirmDeactivate = async () => {
    if (!deactivateTarget) return;
    setSubmitting(true);
    try {
      await subjectService.deactivateSubject(deactivateTarget.id);
      setDeactivateTarget(null);
      setNotice(`Subject ${deactivateTarget.code} was deactivated.`);
      load();
    } catch (err) {
      setNotice(err.message || 'Could not deactivate the subject.');
    } finally {
      setSubmitting(false);
    }
  };

  const columns = [
    {
      key: 'code',
      label: 'Code',
      sortable: true,
      render: (subject) => <span style={{ fontWeight: 600, color: 'var(--navy)' }}>{subject.code}</span>
    },
    { key: 'name', label: 'Subject', sortable: true },
    {
      key: 'tradeId',
      label: 'Trade',
      sortable: true,
      render: (subject) => {
        const trade = tradeById.get(subject.tradeId);
        if (!subject.tradeId) return '—';
        return trade ? `${subject.tradeId} — ${trade.name}` : subject.tradeId;
      }
    },
    {
      key: 'classBatchId',
      label: 'Batch',
      render: (subject) => batchById.get(subject.classBatchId)?.name || subject.classBatchId || 'All batches'
    },
    { key: 'level', label: 'Level', sortable: true },
    {
      key: 'status',
      label: 'Status',
      sortable: true,
      render: (subject) => <StatusPill status={subject.status} />
    },
    ...(canEdit || canDelete
      ? [
          {
            key: 'actions',
            label: 'Actions',
            render: (subject) => (
              <span className="row-actions">
                {canEdit && (
                  <button type="button" className="btn btn-sm" aria-label={`Edit ${subject.code}`} onClick={() => openEdit(subject)}>
                    <Pencil size={13} /> Edit
                  </button>
                )}
                {canDelete && subject.backendStatus !== 'INACTIVE' && (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    aria-label={`Deactivate ${subject.code}`}
                    onClick={() => setDeactivateTarget(subject)}
                  >
                    <Power size={13} /> Deactivate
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
          <h1>Subjects</h1>
          <p>{subjects.length} subjects · linked to trades and batches</p>
        </div>
        {canCreate && (
          <Button variant="primary" onClick={openCreate}>
            <Plus size={15} /> Add subject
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
          <label htmlFor="subject-search">Search</label>
          <SearchBar value={search} onChange={setSearch} placeholder="Search by code, name or level…" />
        </div>
        <div className="f-item">
          <label htmlFor="subject-trade-filter">Trade</label>
          <select id="subject-trade-filter" className="input" value={tradeFilter} onChange={(e) => setTradeFilter(e.target.value)}>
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
          <Loader label="Loading subjects…" />
        ) : (
          <DataTable columns={columns} rows={filtered} emptyMessage="No subjects found" />
        )}
      </div>

      <Modal
        open={showForm}
        onClose={() => !submitting && setShowForm(false)}
        title={editing ? 'Edit subject' : 'Add subject'}
        footer={
          <>
            <Button onClick={() => setShowForm(false)} disabled={submitting}>Cancel</Button>
            <Button variant="primary" onClick={submitForm} disabled={submitting}>
              {submitting ? 'Saving…' : editing ? 'Save changes' : 'Add subject'}
            </Button>
          </>
        }
      >
        {formError && (
          <div className="error-banner" role="alert">
            {formError}
          </div>
        )}
        <div className="form-row">
          <Input
            label="Subject code"
            name="code"
            value={form.code}
            disabled={!!editing}
            onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
            placeholder="e.g. MATH101"
          />
          <Input
            label="Subject name"
            name="name"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder="e.g. Applied Mathematics"
          />
        </div>
        <div className="form-row">
          <Select
            label="Trade"
            name="tradeId"
            value={form.tradeId}
            disabled={!!editing}
            onChange={(e) =>
              setForm((current) => {
                const nextTrade = e.target.value;
                const stillValid = batches.some(
                  (batch) => batch.id === current.classBatchId && (!batch.tradeId || batch.tradeId === nextTrade)
                );
                return { ...current, tradeId: nextTrade, classBatchId: stillValid ? current.classBatchId : '' };
              })
            }
          >
            <option value="">Select trade</option>
            {trades.map((trade) => (
              <option key={trade.code} value={trade.code}>
                {trade.code} — {trade.name}
              </option>
            ))}
          </Select>
          <Select
            label="Batch (optional)"
            name="classBatchId"
            value={form.classBatchId}
            onChange={(e) => setForm({ ...form, classBatchId: e.target.value })}
          >
            <option value="">All batches</option>
            {batchOptions.map((batch) => (
              <option key={batch.id} value={batch.id}>
                {batch.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="form-row">
          <Input
            label="Level"
            name="level"
            value={form.level}
            onChange={(e) => setForm({ ...form, level: e.target.value })}
            placeholder="e.g. General, SR, JR"
          />
          <Select label="Status" name="status" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
            <option>Active</option>
            <option>Inactive</option>
            <option>Suspended</option>
          </Select>
        </div>
        {editing && (
          <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: 0 }}>
            The backend treats the subject code and trade as immutable. Name, batch, level and status
            can be updated.
          </p>
        )}
      </Modal>

      <Modal
        open={!!deactivateTarget}
        onClose={() => !submitting && setDeactivateTarget(null)}
        title="Deactivate subject"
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
          Deactivate <strong>{deactivateTarget?.code}</strong> ({deactivateTarget?.name})? The
          subject is kept for audit and can be reactivated by editing its status.
        </p>
      </Modal>
    </div>
  );
};
