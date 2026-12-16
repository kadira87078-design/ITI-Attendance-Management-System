import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Pencil, Trash2, UserCog } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { batchService } from '../../../services/batchService';
import { teacherService } from '../../../services/teacherService';
import { tradeService } from '../../../services/tradeService';
import { DataTable } from '../../../components/common/DataTable';
import { SearchBar } from '../../../components/common/SearchBar';
import { StatusPill } from '../../../components/common/StatusPill';
import { Modal } from '../../../components/common/Modal';
import { Button } from '../../../components/common/Button';
import { Input, Select } from '../../../components/common/Input';
import { Loader } from '../../../components/common/Loader';

const emptyForm = {
  name: '',
  teacherId: '',
  joiningYear: '',
  tradeId: '',
  batchId: '',
  status: 'Active',
  username: '',
  phone: '',
  address: '',
  joiningDate: '',
  designation: ''
};

export const TeachersPage = () => {
  const { can } = useAuth();
  const [teachers, setTeachers] = useState([]);
  const [trades, setTrades] = useState([]);
  const [batches, setBatches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [permanentTarget, setPermanentTarget] = useState(null);
  const [permanentConfirm, setPermanentConfirm] = useState('');
  const [permanentError, setPermanentError] = useState('');
  const [permanentBusy, setPermanentBusy] = useState(false);

  const canCreate = can('teacher.create');
  const canEdit = can('teacher.edit');
  const canDelete = can('teacher.delete');
  const canPermanentDelete = can('teacher.permanentDelete');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [teacherList, tradeList, batchList] = await Promise.all([
        teacherService.getTeachers(),
        tradeService.getTrades(),
        batchService.getBatches()
      ]);
      setTeachers(teacherList);
      setTrades(tradeList);
      setBatches(batchList);
    } catch (err) {
      setLoadError(err.message || 'Could not load teachers.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const tradeById = useMemo(() => new Map(trades.map((t) => [t.code, t])), [trades]);
  const batchById = useMemo(() => new Map(batches.map((b) => [b.id, b])), [batches]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return teachers;
    return teachers.filter((teacher) =>
      `${teacher.name} ${teacher.email} ${teacher.username || ''} ${teacher.teacherId || ''} ${teacher.loginId || ''} ${teacher.joiningYear || ''} ${teacher.tradeId} ${teacher.batchId}`
        .toLowerCase()
        .includes(q)
    );
  }, [teachers, search]);

  const batchOptions = useMemo(
    () =>
      batches.filter(
        (batch) => !batch.tradeId || !form.tradeId || batch.tradeId === form.tradeId
      ),
    [batches, form.tradeId]
  );

  const openCreate = () => {
    setEditing(null);
    setForm(emptyForm);
    setError('');
    setShowForm(true);
  };

  const openEdit = (teacher) => {
    setEditing(teacher.uid);
    setForm({
      name: teacher.name,
      teacherId: teacher.teacherId || '',
      joiningYear: teacher.joiningYear ? String(teacher.joiningYear) : '',
      tradeId: teacher.tradeId,
      batchId: teacher.batchId,
      status: teacher.status || 'Active',
      username: teacher.username && teacher.username !== teacher.email ? teacher.username : '',
      phone: teacher.phone || '',
      address: teacher.address || '',
      joiningDate: teacher.joiningDate || '',
      designation: teacher.designation || ''
    });
    setError('');
    setShowForm(true);
  };

  const changeTrade = (tradeId) => {
    setForm((current) => {
      const selected = batches.find(
        (batch) => batch.id === current.batchId && (!batch.tradeId || batch.tradeId === tradeId)
      );
      const fallback = batches.find((batch) => !batch.tradeId || batch.tradeId === tradeId);
      return {
        ...current,
        tradeId,
        batchId: selected?.id || fallback?.id || ''
      };
    });
  };

  const submit = async () => {
    setError('');
    setNotice('');
    if (!form.name.trim()) return setError('Full name is required.');
    if (!editing && !form.tradeId) {
      return setError('Trade is required to generate the teacher Login ID (TRADE@JOINING_YEAR).');
    }
    if (!editing && !/^\d{4}$/.test(String(form.joiningYear || '').trim())) {
      return setError('Joining year (4 digits, e.g. 2022) is required to generate the teacher Login ID.');
    }
    if (editing && form.joiningYear && !/^\d{4}$/.test(String(form.joiningYear).trim())) {
      return setError('Joining year must be 4 digits (e.g. 2022).');
    }

    setSubmitting(true);
    try {
      if (editing) {
        const result = await teacherService.updateTeacher(editing, form);
        setNotice(
          [result.notice, result.warning, result.assignmentWarning]
            .filter(Boolean)
            .join(' ') || 'Teacher updated.'
        );
      } else {
        const result = await teacherService.createTeacher(form);
        setNotice(
          [
            `Teacher created. Login ID: ${result.loginId || '—'} (initial password policy: “teacher”).`,
            result.profileWarning,
            result.assignmentWarning
          ]
            .filter(Boolean)
            .join(' ')
        );
      }
      setShowForm(false);
      load();
    } catch (err) {
      setError(err.message || 'Could not save the teacher.');
    } finally {
      setSubmitting(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setSubmitting(true);
    try {
      await teacherService.deleteTeacher(deleteTarget.uid);
      setDeleteTarget(null);
      setNotice(`Teacher ${deleteTarget.name} was soft-deleted and their sign-in account disabled.`);
      load();
    } catch (err) {
      setNotice(err.message || 'Could not delete the teacher.');
    } finally {
      setSubmitting(false);
    }
  };

  const confirmPermanentDelete = async () => {
    if (!permanentTarget) return;
    setPermanentBusy(true);
    setPermanentError('');
    try {
      const result = await teacherService.permanentDeleteTeacher(
        permanentTarget.uid,
        permanentConfirm.trim().toUpperCase(),
      );
      setNotice(result.notice || `Teacher ${permanentTarget.name} was permanently deleted.`);
      setPermanentTarget(null);
      setPermanentConfirm('');
      load();
    } catch (err) {
      // Backend reference blocks (failed-precondition) are shown verbatim.
      setPermanentError(err.message || 'Could not permanently delete the teacher.');
    } finally {
      setPermanentBusy(false);
    }
  };

  const columns = [
    {
      key: 'name',
      label: 'Name',
      sortable: true,
      render: (teacher) => <span style={{ fontWeight: 600, color: 'var(--navy)' }}>{teacher.name}</span>
    },
    { key: 'email', label: 'Login email', sortable: true },
    { key: 'teacherId', label: 'Teacher ID', sortable: true, render: (teacher) => teacher.teacherId || '—' },
    { key: 'loginId', label: 'Login ID', sortable: true, render: (teacher) => teacher.loginId || '—' },
    {
      key: 'tradeId',
      label: 'Primary trade',
      sortable: true,
      render: (teacher) =>
        teacher.tradeId
          ? `${teacher.tradeId}${tradeById.get(teacher.tradeId) ? ` — ${tradeById.get(teacher.tradeId).name}` : ''}`
          : '—'
    },
    {
      key: 'batchId',
      label: 'Primary batch',
      render: (teacher) => batchById.get(teacher.batchId)?.name || teacher.batchId || '—'
    },
    {
      key: 'status',
      label: 'Status',
      sortable: true,
      render: (teacher) => <StatusPill status={teacher.status} />
    },
    ...(canEdit || canDelete || canPermanentDelete
      ? [
          {
            key: 'actions',
            label: 'Actions',
            render: (teacher) => (
              <span className="row-actions">
                <Link className="btn btn-sm" to={`/assignments?teacher=${teacher.uid}`}>
                  <UserCog size={13} /> Assignments
                </Link>
                {canEdit && (
                  <button type="button" className="btn btn-sm" aria-label={`Edit ${teacher.name}`} onClick={() => openEdit(teacher)}>
                    <Pencil size={13} /> Edit
                  </button>
                )}
                {canDelete && (
                  <button type="button" className="btn btn-sm btn-danger" aria-label={`Deactivate ${teacher.name}`} onClick={() => setDeleteTarget(teacher)}>
                    <Trash2 size={13} /> Deactivate
                  </button>
                )}
                {canPermanentDelete && (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    aria-label={`Permanently delete ${teacher.name}`}
                    onClick={() => {
                      setPermanentError('');
                      setPermanentConfirm('');
                      setPermanentTarget(teacher);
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
          <h1>Teachers</h1>
          <p>{teachers.length} teachers · managed by the Administrator</p>
        </div>
        {canCreate && (
          <Button variant="primary" onClick={openCreate}>
            <Plus size={15} /> Create teacher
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
          <label htmlFor="teacher-search">Search</label>
          <SearchBar value={search} onChange={setSearch} placeholder="Search by name, email or trade…" />
        </div>
      </div>

      <div className="card">
        {loading ? (
          <Loader label="Loading teachers…" />
        ) : (
          <DataTable columns={columns} rows={filtered} emptyMessage="No teachers found" />
        )}
      </div>

      <Modal
        open={showForm}
        onClose={() => !submitting && setShowForm(false)}
        title={editing ? 'Edit teacher' : 'Create teacher'}
        footer={
          <>
            <Button onClick={() => setShowForm(false)} disabled={submitting}>Cancel</Button>
            <Button variant="primary" onClick={submit} disabled={submitting}>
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
          disabled={!!editing}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
          placeholder="Teacher name"
        />
        <div className="form-row">
          <Input
            label="Teacher ID (optional)"
            name="teacherId"
            value={form.teacherId}
            onChange={(e) => setForm({ ...form, teacherId: e.target.value })}
            placeholder="Staff identifier"
          />
          <Input
            label="Joining year"
            name="joiningYear"
            value={form.joiningYear}
            onChange={(e) => setForm({ ...form, joiningYear: e.target.value })}
            placeholder="e.g. 2022"
          />
        </div>
        {form.tradeId && /^\d{4}$/.test(String(form.joiningYear || '').trim()) && (
          <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: '0 0 10px' }}>
            Login ID will be <strong>{`${form.tradeId.toUpperCase()}@${String(form.joiningYear).trim()}`}</strong> ·
            initial password policy: <strong>teacher</strong>
          </p>
        )}
        <div className="form-row">
          <Select
            label="Primary trade"
            name="tradeId"
            value={form.tradeId}
            onChange={(e) => changeTrade(e.target.value)}
          >
            <option value="">No trade</option>
            {trades.map((trade) => (
              <option key={trade.code} value={trade.code}>
                {trade.code} — {trade.name}
              </option>
            ))}
          </Select>
          <Select
            label="Primary batch"
            name="batchId"
            value={form.batchId}
            onChange={(e) => setForm({ ...form, batchId: e.target.value })}
          >
            <option value="">No batch</option>
            {batchOptions.map((batch) => (
              <option key={batch.id} value={batch.id}>
                {batch.name}
              </option>
            ))}
          </Select>
        </div>
        <Select label="Status" name="status" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
          <option>Active</option>
          <option>Inactive</option>
          <option>Suspended</option>
        </Select>
        <div className="form-row">
          <Input
            label="Username (optional)"
            name="username"
            value={form.username}
            onChange={(e) => setForm({ ...form, username: e.target.value.toLowerCase() })}
            placeholder="e.g. alice.teacher (derived from email if blank)"
          />
          <Input
            label="Phone (optional)"
            name="phone"
            value={form.phone}
            onChange={(e) => setForm({ ...form, phone: e.target.value })}
            placeholder="Phone number"
          />
        </div>
        <div className="form-row">
          <Input
            label="Joining date (optional)"
            name="joiningDate"
            type="date"
            value={form.joiningDate}
            onChange={(e) => setForm({ ...form, joiningDate: e.target.value })}
          />
          <Input
            label="Designation (optional)"
            name="designation"
            value={form.designation}
            onChange={(e) => setForm({ ...form, designation: e.target.value })}
            placeholder="e.g. Senior Instructor"
          />
        </div>
        <Input
          label="Address (optional)"
          name="address"
          value={form.address}
          onChange={(e) => setForm({ ...form, address: e.target.value })}
          placeholder="Home address"
        />
        {editing ? (
          <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: 0 }}>
            The backend update API supports trade, batch and status. Use the Assignments page to
            manage trade/batch scopes.
          </p>
        ) : (
          <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: 0 }}>
            Login ID is generated as TRADE@JOINING_YEAR with initial password policy
            “teacher”. One Login ID per trade + joining year — duplicates are rejected.
          </p>
        )}
      </Modal>

      <Modal
        open={!!deleteTarget}
        onClose={() => !submitting && setDeleteTarget(null)}
        title="Deactivate teacher"
        footer={
          <>
            <Button onClick={() => setDeleteTarget(null)} disabled={submitting}>Cancel</Button>
            <Button variant="danger" onClick={confirmDelete} disabled={submitting}>
              <Trash2 size={14} style={{ verticalAlign: -2 }} /> {submitting ? 'Deactivating…' : 'Deactivate'}
            </Button>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          Deactivate <strong>{deleteTarget?.name}</strong>? The record is kept for audit, marked
          inactive, and the sign-in account is disabled.
        </p>
      </Modal>

      <Modal
        open={!!permanentTarget}
        onClose={() => !permanentBusy && setPermanentTarget(null)}
        title="Delete teacher permanently"
        footer={
          <>
            <Button onClick={() => setPermanentTarget(null)} disabled={permanentBusy}>Cancel</Button>
            <Button
              variant="danger"
              onClick={confirmPermanentDelete}
              disabled={
                permanentBusy ||
                !permanentTarget?.loginId ||
                permanentConfirm.trim().toUpperCase() !== String(permanentTarget.loginId).toUpperCase()
              }
            >
              <Trash2 size={14} style={{ verticalAlign: -2 }} /> {permanentBusy ? 'Deleting…' : 'Delete permanently'}
            </Button>
          </>
        }
      >
        <p style={{ margin: '0 0 12px' }}>
          This permanently deletes the teacher <strong>{permanentTarget?.name}</strong>, their profile,
          and their login account. This cannot be undone. If any assignment or request record still
          references this teacher, deletion will be blocked — deactivate the teacher instead.
          Historical attendance records are never deleted.
        </p>
        {permanentError && (
          <div className="error-banner" role="alert" style={{ marginBottom: 12 }}>{permanentError}</div>
        )}
        <div className="kv-grid" style={{ marginBottom: 12 }}>
          <div className="kv"><div className="k">Teacher name</div><div className="v">{permanentTarget?.name || '—'}</div></div>
          <div className="kv"><div className="k">Login ID</div><div className="v">{permanentTarget?.loginId || '—'}</div></div>
          <div className="kv"><div className="k">Trade</div><div className="v">{permanentTarget?.tradeId || '—'}</div></div>
          <div className="kv"><div className="k">Batch</div><div className="v">{batchById.get(permanentTarget?.batchId)?.name || permanentTarget?.batchId || '—'}</div></div>
        </div>
        <Input
          label={`Type the Login ID (${permanentTarget?.loginId || '—'}) to confirm`}
          name="permanentTeacherConfirm"
          value={permanentConfirm}
          onChange={(e) => setPermanentConfirm(e.target.value.toUpperCase())}
          placeholder={permanentTarget?.loginId || ''}
          autoComplete="off"
        />
      </Modal>
    </div>
  );
};
