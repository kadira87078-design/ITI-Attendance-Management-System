import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, UserCog, X } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { assignmentService } from '../../../services/assignmentService';
import { teacherService } from '../../../services/teacherService';
import { tradeService } from '../../../services/tradeService';
import { callFunction } from '../../../services/api';
import { DataTable } from '../../../components/common/DataTable';
import { SearchBar } from '../../../components/common/SearchBar';
import { Modal } from '../../../components/common/Modal';
import { Button } from '../../../components/common/Button';
import { Select } from '../../../components/common/Input';
import { Loader } from '../../../components/common/Loader';
import { StatusPill } from '../../../components/common/StatusPill';
import { TeacherFormModal } from '../teachers/TeacherFormModal';
import { PrincipalFormModal } from '../principals/PrincipalFormModal';
import { buildCredentialText } from '../../../utils/credentials';

/**
 * Assign page: teacher-to-trade assignments plus creation of new
 * Teacher and Principal accounts (the only place those Add actions
 * exist). Editing/viewing teachers and principals stays on their own
 * pages. Batch assignments are no longer offered or shown here;
 * existing batch assignment records are preserved untouched.
 */
export const AssignmentsPage = () => {
  const { can } = useAuth();
  const [params] = useSearchParams();
  const [teachers, setTeachers] = useState([]);
  const [trades, setTrades] = useState([]);
  const [principals, setPrincipals] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tradesLoading, setTradesLoading] = useState(false);
  const [tradesLoaded, setTradesLoaded] = useState(false);
  const [tradesError, setTradesError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ teacherUid: '', targetId: '' });
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [removeTarget, setRemoveTarget] = useState(null);
  const [showTeacherForm, setShowTeacherForm] = useState(false);
  const [showPrincipalForm, setShowPrincipalForm] = useState(false);
  const [createdTeacherCredentials, setCreatedTeacherCredentials] = useState(null);
  const [teacherCopyState, setTeacherCopyState] = useState('idle');

  const canCreateTeacher = can('teacher.create');
  const canManagePrincipal = can('principal.manage');

  // Trades load independently: a teacher/assignment/principal failure
  // must never discard successfully loaded trades (dropdowns depend on
  // them), and vice versa. Each source settles on its own.
  const refreshTrades = useCallback(async () => {
    setTradesLoading(true);
    try {
      const tradeList = await tradeService.getTrades();
      setTrades(tradeList);
      setTradesLoaded(true);
      setTradesError('');
      return true;
    } catch (err) {
      setTradesError(err.message || 'Could not load trades.');
      return false;
    } finally {
      setTradesLoading(false);
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    const settled = await Promise.allSettled([
      teacherService.getTeachers(),
      tradeService.getTrades(),
      assignmentService.listAssignments(),
      ...(canManagePrincipal ? [callFunction('listPrincipals', {})] : [])
    ]);
    const [teacherResult, tradeResult, assignmentResult, principalResult] = settled;
    const failures = [];
    if (teacherResult.status === 'fulfilled') setTeachers(teacherResult.value);
    else failures.push(teacherResult.reason?.message || 'Could not load teachers.');
    if (tradeResult.status === 'fulfilled') {
      setTrades(tradeResult.value);
      setTradesLoaded(true);
      setTradesError('');
    } else {
      setTradesError(tradeResult.reason?.message || 'Could not load trades.');
    }
    if (assignmentResult.status === 'fulfilled') setAssignments(assignmentResult.value);
    else failures.push(assignmentResult.reason?.message || 'Could not load assignments.');
    if (principalResult?.status === 'fulfilled') {
      setPrincipals(principalResult.value?.principals || []);
    }
    if (failures.length) setLoadError(failures.join(' '));
    setLoading(false);
  }, [canManagePrincipal]);

  // Validate/refetch trades immediately before opening the teacher
  // creation modal so the dropdown never renders stale or empty data
  // from a failed earlier load.
  const openTeacherForm = async () => {
    await refreshTrades();
    setShowTeacherForm(true);
  };

  useEffect(() => {
    load();
  }, [load]);

  const tradeById = useMemo(() => new Map(trades.map((trade) => [trade.code, trade])), [trades]);
  const teacherById = useMemo(() => new Map(teachers.map((teacher) => [teacher.uid, teacher])), [teachers]);

  const byTeacher = useMemo(() => {
    const map = new Map();
    assignments.forEach((assignment) => {
      if (!assignment.tradeId) return;
      if (!map.has(assignment.teacherUid)) {
        map.set(assignment.teacherUid, []);
      }
      map.get(assignment.teacherUid).push(assignment);
    });
    return map;
  }, [assignments]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return teachers
      .map((teacher) => ({
        ...teacher,
        assignmentTrades: byTeacher.get(teacher.uid) || []
      }))
      .filter((teacher) => {
        if (!q) return true;
        return `${teacher.name} ${teacher.email}`.toLowerCase().includes(q);
      });
  }, [teachers, byTeacher, search]);

  const openAssign = (teacherUid = '') => {
    const firstTrade = trades[0]?.code || '';
    setForm({ teacherUid, targetId: firstTrade });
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

  const submit = async () => {
    setFormError('');
    setNotice('');
    if (!form.teacherUid) return setFormError('Select a teacher.');
    if (!form.targetId) {
      return setFormError('Select a trade.');
    }

    setSubmitting(true);
    try {
      const result = await assignmentService.assignToTrade(form.teacherUid, form.targetId);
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
      await assignmentService.remove(removeTarget.teacherUid, { tradeId: removeTarget.tradeId });
      setRemoveTarget(null);
      setNotice('Assignment removed.');
      load();
    } catch (err) {
      setFormError(err.message || 'Could not remove the assignment.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateTeacher = async (values) => {
    setNotice('');
    // Only reached with a credential dialog after the backend confirms
    // creation; failures throw to the form and show no credentials.
    const result = await teacherService.createTeacher(values);
    setCreatedTeacherCredentials({
      name: result.name || values.name,
      email: result.email || values.email,
      loginId: result.loginId || '',
      password: result.initialPassword || ''
    });
    setTeacherCopyState('idle');
    setNotice(
      [
        result.profileWarning,
        result.assignmentWarning
      ]
        .filter(Boolean)
        .join(' ')
    );
    load();
  };

  const closeTeacherCredentials = () => {
    setCreatedTeacherCredentials(null);
    setTeacherCopyState('idle');
  };

  const copyTeacherCredentials = async () => {
    if (!createdTeacherCredentials) return;
    const text = buildCredentialText({
      name: createdTeacherCredentials.name,
      email: createdTeacherCredentials.email,
      username: createdTeacherCredentials.loginId,
      password: createdTeacherCredentials.password
    });
    try {
      await navigator.clipboard.writeText(text);
      setTeacherCopyState('copied');
    } catch {
      setTeacherCopyState('failed');
    }
  };

  const handleCreatePrincipal = async (values) => {
    setNotice('');
    await callFunction('createPrincipal', {
      name: values.name,
      email: values.email,
      loginId: values.loginId,
      password: values.password,
      confirmPassword: values.confirmPassword,
      status: values.status,
      phone: values.phone
    });
    setNotice('Principal account created. Share the Login ID and password securely.');
    load();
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
      key: 'actions',
      label: 'Actions',
      render: (teacher) => (
        <button type="button" className="btn btn-sm" onClick={() => openAssign(teacher.uid)}>
          <Plus size={13} /> Assign
        </button>
      )
    }
  ];

  const principalColumns = [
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
    }
  ];

  return (
    <div>
      <div className="page-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1>Assign</h1>
          <p>{assignments.length} assignments · assign teachers to trades and add teacher/principal accounts</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {canCreateTeacher && (
            <Button onClick={openTeacherForm} disabled={tradesLoading}>
              <Plus size={15} /> Add Teacher
            </Button>
          )}
          {canManagePrincipal && (
            <Button onClick={() => setShowPrincipalForm(true)}>
              <Plus size={15} /> Add Principal
            </Button>
          )}
          <Button variant="primary" onClick={() => openAssign()}>
            <UserCog size={15} /> Assign teacher
          </Button>
        </div>
      </div>

      {notice && (
        <div className="error-banner" role="status" style={{ background: '#e6f7ef', borderColor: '#bfe6d2', color: '#138454' }}>
          {notice}
        </div>
      )}
      {tradesError && (
        <div className="error-banner" role="alert">
          Trades could not be loaded: {tradesError}{' '}
          <button type="button" className="btn btn-sm" onClick={refreshTrades} style={{ marginLeft: 8 }}>
            Retry trades
          </button>
        </div>
      )}
      {loadError && (
        <div className="error-banner" role="alert">
          {loadError}{' '}
          <button type="button" className="btn btn-sm" onClick={load}>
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

      {canManagePrincipal && (
        <div className="card" style={{ marginTop: 16 }}>
          <h3 className="section-title" style={{ padding: '20px 22px 0' }}>Principals</h3>
          <p className="section-sub" style={{ padding: '0 22px' }}>Principal accounts · managed with read-only access</p>
          {loading ? (
            <Loader label="Loading principals…" />
          ) : (
            <DataTable columns={principalColumns} rows={principals} emptyMessage="No principal accounts found" />
          )}
        </div>
      )}

      <TeacherFormModal
        open={showTeacherForm}
        mode="create"
        trades={trades}
        tradesLoading={tradesLoading}
        tradesLoaded={tradesLoaded}
        tradesError={tradesError}
        onClose={() => setShowTeacherForm(false)}
        onSubmit={handleCreateTeacher}
      />
      <PrincipalFormModal
        open={showPrincipalForm}
        mode="create"
        onClose={() => setShowPrincipalForm(false)}
        onSubmit={handleCreatePrincipal}
      />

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
        <Select
          label="Trade"
          name="targetId"
          value={form.targetId}
          onChange={(e) => setForm({ ...form, targetId: e.target.value })}
        >
          <option value="">Select trade</option>
          {trades.map((trade) => (
            <option key={trade.code} value={trade.code}>
              {trade.code} — {trade.name}
            </option>
          ))}
        </Select>
        <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: 0 }}>
          Assignments control which students a teacher can see. A teacher can have multiple trade assignments.
        </p>
      </Modal>

      <Modal
        open={!!createdTeacherCredentials}
        onClose={closeTeacherCredentials}
        title="Teacher account created"
        footer={
          <>
            <Button onClick={copyTeacherCredentials}>Copy credentials</Button>
            <Button variant="primary" onClick={closeTeacherCredentials}>Done</Button>
          </>
        }
      >
        {createdTeacherCredentials && (
          <div>
            <p style={{ marginTop: 0 }}>
              <strong>{createdTeacherCredentials.name}</strong> can now sign in. Sign in using Login ID and Password.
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
                ['Name', createdTeacherCredentials.name],
                ['Login ID', createdTeacherCredentials.loginId],
                ['Password', createdTeacherCredentials.password]
              ].map(([label, value]) => (
                <div
                  key={label}
                  style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}
                >
                  <span style={{ color: 'var(--muted)' }}>{label}</span>
                  <strong
                    style={{
                      textAlign: 'right',
                      wordBreak: 'break-all',
                      fontFamily: label === 'Password' ? 'monospace' : 'inherit'
                    }}
                  >
                    {value}
                  </strong>
                </div>
              ))}
            </div>
            <p style={{ color: '#b45309', fontSize: 12.5, marginBottom: 0 }}>
              This password is shown only once and is not stored in the database or in browser
              storage. Give these details now; closing this dialog clears them from memory.
            </p>
            {teacherCopyState === 'copied' && (
              <p role="status" style={{ fontSize: 12.5, marginBottom: 0 }}>
                Copied to clipboard.
              </p>
            )}
            {teacherCopyState === 'failed' && (
              <p role="alert" style={{ fontSize: 12.5, marginBottom: 0 }}>
                Could not copy automatically. Select the text above and copy it manually.
              </p>
            )}
          </div>
        )}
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
          Remove the trade assignment for{' '}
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
