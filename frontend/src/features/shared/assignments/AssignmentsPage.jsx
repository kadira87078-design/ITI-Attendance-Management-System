import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, UserCog, X } from 'lucide-react';
import { assignmentService } from '../../../services/assignmentService';
import { batchService } from '../../../services/batchService';
import { teacherService } from '../../../services/teacherService';
import { tradeService } from '../../../services/tradeService';
import { DataTable } from '../../../components/common/DataTable';
import { SearchBar } from '../../../components/common/SearchBar';
import { Modal } from '../../../components/common/Modal';
import { Button } from '../../../components/common/Button';
import { Select } from '../../../components/common/Input';
import { Loader } from '../../../components/common/Loader';

export const AssignmentsPage = () => {
  const [params] = useSearchParams();
  const [teachers, setTeachers] = useState([]);
  const [trades, setTrades] = useState([]);
  const [batches, setBatches] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ teacherUid: '', type: 'trade', targetId: '' });
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [removeTarget, setRemoveTarget] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [teacherList, tradeList, batchList, assignmentList] = await Promise.all([
        teacherService.getTeachers(),
        tradeService.getTrades(),
        batchService.getBatches(),
        assignmentService.listAssignments()
      ]);
      setTeachers(teacherList);
      setTrades(tradeList);
      setBatches(batchList);
      setAssignments(assignmentList);
    } catch (err) {
      setLoadError(err.message || 'Could not load teacher assignments.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const tradeById = useMemo(() => new Map(trades.map((trade) => [trade.code, trade])), [trades]);
  const batchById = useMemo(() => new Map(batches.map((batch) => [batch.id, batch])), [batches]);
  const teacherById = useMemo(() => new Map(teachers.map((teacher) => [teacher.uid, teacher])), [teachers]);

  const byTeacher = useMemo(() => {
    const map = new Map();
    assignments.forEach((assignment) => {
      if (!map.has(assignment.teacherUid)) {
        map.set(assignment.teacherUid, { trades: [], batches: [] });
      }
      const entry = map.get(assignment.teacherUid);
      if (assignment.tradeId) entry.trades.push(assignment);
      if (assignment.batchId) entry.batches.push(assignment);
    });
    return map;
  }, [assignments]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return teachers
      .map((teacher) => {
        const entry = byTeacher.get(teacher.uid) || { trades: [], batches: [] };
        return { ...teacher, assignmentTrades: entry.trades, assignmentBatches: entry.batches };
      })
      .filter((teacher) => {
        if (!q) return true;
        return `${teacher.name} ${teacher.email}`.toLowerCase().includes(q);
      });
  }, [teachers, byTeacher, search]);

  const openAssign = (teacherUid = '') => {
    const firstTrade = trades[0]?.code || '';
    setForm({ teacherUid, type: 'trade', targetId: firstTrade });
    setFormError('');
    setShowForm(true);
  };

  useEffect(() => {
    const teacherUid = params.get('teacher');
    if (teacherUid && teachers.length && !loading) {
      openAssign(teacherUid);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teachers.length, loading]);

  const changeType = (type) => {
    setForm((current) => ({
      ...current,
      type,
      targetId: type === 'trade' ? trades[0]?.code || '' : batches[0]?.id || ''
    }));
  };

  const submit = async () => {
    setFormError('');
    setNotice('');
    if (!form.teacherUid) return setFormError('Select a teacher.');
    if (!form.targetId) {
      return setFormError(
        form.type === 'trade' ? 'Select a trade.' : 'Select a batch. Create a batch first if none exist.'
      );
    }

    setSubmitting(true);
    try {
      const result =
        form.type === 'trade'
          ? await assignmentService.assignToTrade(form.teacherUid, form.targetId)
          : await assignmentService.assignToBatch(form.teacherUid, form.targetId);
      setNotice(result.notice || 'Teacher assigned.');
      setShowForm(false);
      load();
    } catch (err) {
      setFormError(err.message || 'Could not assign the teacher.');
    } finally {
      setSubmitting(false);
    }
  };

  const confirmRemove = async () => {
    if (!removeTarget) return;
    setSubmitting(true);
    try {
      const payload = removeTarget.tradeId
        ? { tradeId: removeTarget.tradeId }
        : { batchId: removeTarget.batchId };
      await assignmentService.remove(removeTarget.teacherUid, payload);
      setRemoveTarget(null);
      setNotice('Assignment removed.');
      load();
    } catch (err) {
      setNotice(err.message || 'Could not remove the assignment.');
    } finally {
      setSubmitting(false);
    }
  };

  const pill = (label, onRemove, key) => (
    <span key={key} className="pill pill-role" style={{ textTransform: 'none', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      {label}
      <button
        type="button"
        className="btn btn-sm"
        style={{ padding: '0 4px', border: 'none', background: 'transparent', color: 'inherit' }}
        aria-label={`Remove ${label} assignment`}
        onClick={() => onRemove()}
      >
        <X size={12} />
      </button>
    </span>
  );

  const columns = [
    {
      key: 'name',
      label: 'Teacher',
      sortable: true,
      render: (teacher) => (
        <div>
          <div style={{ fontWeight: 600, color: 'var(--navy)' }}>{teacher.name}</div>
          <div style={{ color: 'var(--muted)', fontSize: 12.5 }}>{teacher.email}</div>
        </div>
      )
    },
    {
      key: 'trades',
      label: 'Trade assignments',
      render: (teacher) =>
        teacher.assignmentTrades.length ? (
          <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {teacher.assignmentTrades.map((assignment) =>
              pill(
                tradeById.get(assignment.tradeId)?.name || assignment.tradeId,
                () => setRemoveTarget({ ...assignment, teacherName: teacher.name }),
                `${assignment.id}`
              )
            )}
          </span>
        ) : (
          <span style={{ color: 'var(--muted)' }}>—</span>
        )
    },
    {
      key: 'batches',
      label: 'Batch assignments',
      render: (teacher) =>
        teacher.assignmentBatches.length ? (
          <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {teacher.assignmentBatches.map((assignment) =>
              pill(
                batchById.get(assignment.batchId)?.name || assignment.batchId,
                () => setRemoveTarget({ ...assignment, teacherName: teacher.name }),
                `${assignment.id}`
              )
            )}
          </span>
        ) : (
          <span style={{ color: 'var(--muted)' }}>—</span>
        )
    },
    {
      key: 'actions',
      label: 'Actions',
      render: (teacher) => (
        <button type="button" className="btn btn-sm" onClick={() => openAssign(teacher.uid)}>
          <Plus size={13} /> Assign
        </button>
      )
    }
  ];

  return (
    <div>
      <div className="page-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1>Teacher Assignments</h1>
          <p>{assignments.length} assignments · controls which students each teacher can access</p>
        </div>
        <Button variant="primary" onClick={() => openAssign()}>
          <UserCog size={15} /> Assign teacher
        </Button>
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
          <label htmlFor="assignment-search">Search</label>
          <SearchBar value={search} onChange={setSearch} placeholder="Search by teacher name or email…" />
        </div>
      </div>

      <div className="card">
        {loading ? (
          <Loader label="Loading assignments…" />
        ) : (
          <DataTable columns={columns} rows={rows} emptyMessage="No teachers found" />
        )}
      </div>

      <Modal
        open={showForm}
        onClose={() => !submitting && setShowForm(false)}
        title="Assign teacher"
        footer={
          <>
            <Button onClick={() => setShowForm(false)} disabled={submitting}>Cancel</Button>
            <Button variant="primary" onClick={submit} disabled={submitting}>
              {submitting ? 'Assigning…' : 'Assign'}
            </Button>
          </>
        }
      >
        {formError && (
          <div className="error-banner" role="alert">
            {formError}
          </div>
        )}
        <Select
          label="Teacher"
          name="teacherUid"
          value={form.teacherUid}
          onChange={(e) => setForm({ ...form, teacherUid: e.target.value })}
        >
          <option value="">Select teacher</option>
          {teachers.map((teacher) => (
            <option key={teacher.uid} value={teacher.uid}>
              {teacher.name} — {teacher.email}
            </option>
          ))}
        </Select>
        <div className="form-row">
          <Select label="Assign to" name="type" value={form.type} onChange={(e) => changeType(e.target.value)}>
            <option value="trade">Trade</option>
            <option value="batch">Batch</option>
          </Select>
          <Select
            label={form.type === 'trade' ? 'Trade' : 'Batch'}
            name="targetId"
            value={form.targetId}
            onChange={(e) => setForm({ ...form, targetId: e.target.value })}
          >
            {form.type === 'trade' ? (
              <>
                <option value="">Select trade</option>
                {trades.map((trade) => (
                  <option key={trade.code} value={trade.code}>
                    {trade.code} — {trade.name}
                  </option>
                ))}
              </>
            ) : (
              <>
                <option value="">Select batch</option>
                {batches.map((batch) => (
                  <option key={batch.id} value={batch.id}>
                    {batch.name}
                  </option>
                ))}
              </>
            )}
          </Select>
        </div>
        <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: 0 }}>
          Assignments control which students and subjects a teacher can see. A teacher can have
          multiple trade and batch assignments.
        </p>
      </Modal>

      <Modal
        open={!!removeTarget}
        onClose={() => !submitting && setRemoveTarget(null)}
        title="Remove assignment"
        footer={
          <>
            <Button onClick={() => setRemoveTarget(null)} disabled={submitting}>Cancel</Button>
            <Button variant="danger" onClick={confirmRemove} disabled={submitting}>
              <X size={14} style={{ verticalAlign: -2 }} /> {submitting ? 'Removing…' : 'Remove'}
            </Button>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          Remove the {removeTarget?.tradeId ? 'trade' : 'batch'} assignment for{' '}
          <strong>
            {removeTarget?.teacherId
              ? teacherById.get(removeTarget.teacherId)?.name
              : removeTarget?.teacherName}
          </strong>
          ? They will lose access to the associated students.
        </p>
      </Modal>
    </div>
  );
};
