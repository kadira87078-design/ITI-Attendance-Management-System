import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Pencil, Trash2, UserCog } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { teacherService } from '../../../services/teacherService';
import { tradeService } from '../../../services/tradeService';
import { DataTable } from '../../../components/common/DataTable';
import { SearchBar } from '../../../components/common/SearchBar';
import { StatusPill } from '../../../components/common/StatusPill';
import { Modal } from '../../../components/common/Modal';
import { Button } from '../../../components/common/Button';
import { Input } from '../../../components/common/Input';
import { Loader } from '../../../components/common/Loader';
import { TeacherFormModal } from './TeacherFormModal';
import { joiningDateDisplay } from '../../../utils/dateUtils';

export const TeachersPage = () => {
  const { can } = useAuth();
  const [teachers, setTeachers] = useState([]);
  const [trades, setTrades] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editingTeacher, setEditingTeacher] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [permanentTarget, setPermanentTarget] = useState(null);
  const [permanentConfirm, setPermanentConfirm] = useState('');
  const [permanentError, setPermanentError] = useState('');
  const [permanentBusy, setPermanentBusy] = useState(false);

  const canEdit = can('teacher.edit');
  const canDelete = can('teacher.delete');
  const canPermanentDelete = can('teacher.permanentDelete');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [teacherList, tradeList] = await Promise.all([
        teacherService.getTeachers(),
        tradeService.getTrades()
      ]);
      setTeachers(teacherList);
      setTrades(tradeList);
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

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return teachers;
    return teachers.filter((teacher) =>
      `${teacher.name} ${teacher.email} ${teacher.username || ''} ${teacher.teacherId || ''} ${teacher.loginId || ''} ${joiningDateDisplay(teacher)} ${teacher.joiningYear || ''} ${teacher.tradeId}`
        .toLowerCase()
        .includes(q)
    );
  }, [teachers, search]);

  const openEdit = (teacher) => {
    setEditingTeacher(teacher);
    setShowForm(true);
  };

  const submitTeacher = async (values) => {
    setNotice('');
    const result = await teacherService.updateTeacher(editingTeacher.uid, values);
    setNotice(
      [result.notice, result.warning, result.assignmentWarning]
        .filter(Boolean)
        .join(' ') || 'Teacher updated.'
    );
    load();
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
      key: 'joiningDate',
      label: 'Joining date',
      sortable: true,
      render: (teacher) => joiningDateDisplay(teacher) || '—'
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
                <Link className="btn btn-sm" to={`/assign?teacher=${teacher.uid}`}>
                  <UserCog size={13} /> Assign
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
          <p>{teachers.length} teachers · managed by the Administrator · Add teachers from the Assign page</p>
        </div>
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

      <TeacherFormModal
        open={showForm}
        mode="edit"
        teacher={editingTeacher}
        trades={trades}
        onClose={() => setShowForm(false)}
        onSubmit={submitTeacher}
      />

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
                !(permanentTarget?.loginId || permanentTarget?.teacherId || permanentTarget?.email) ||
                permanentConfirm.trim().toUpperCase() !==
                  String(permanentTarget?.loginId || permanentTarget?.teacherId || permanentTarget?.email || '').toUpperCase()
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
          <div className="kv"><div className="k">Login ID</div><div className="v">{permanentTarget?.loginId || permanentTarget?.teacherId || permanentTarget?.email || '—'}</div></div>
          <div className="kv"><div className="k">Trade</div><div className="v">{permanentTarget?.tradeId || '—'}</div></div>
          <div className="kv"><div className="k">Joining date</div><div className="v">{joiningDateDisplay(permanentTarget || {}) || '—'}</div></div>
        </div>
        <Input
          label={`Type the Login ID (${permanentTarget?.loginId || permanentTarget?.teacherId || permanentTarget?.email || '—'}) to confirm`}
          name="permanentTeacherConfirm"
          value={permanentConfirm}
          onChange={(e) => setPermanentConfirm(e.target.value.toUpperCase())}
          placeholder={permanentTarget?.loginId || permanentTarget?.teacherId || permanentTarget?.email || ''}
          autoComplete="off"
        />
      </Modal>
    </div>
  );
};
