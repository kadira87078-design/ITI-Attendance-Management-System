import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, NavLink, useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, Trash2, Pencil, UserRoundCheck } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { useHolidays } from '../../../contexts/HolidayContext';
import { attendanceService } from '../../../services/attendanceService';
import { studentService } from '../../../services/studentService';
import { tradeService } from '../../../services/tradeService';
import { DataTable } from '../../../components/common/DataTable';
import { Pagination, SearchBar } from '../../../components/common/SearchBar';
import { StatusPill } from '../../../components/common/StatusPill';
import { Modal } from '../../../components/common/Modal';
import { Button } from '../../../components/common/Button';
import { Input, Select } from '../../../components/common/Input';
import { Loader } from '../../../components/common/Loader';
import { todayKey } from '../../../utils/dateUtils';
import { buildCredentialText } from '../../../utils/credentials';
import { isValidPhoneInput, PHONE_REQUIRED_MESSAGE, PHONE_INVALID_MESSAGE } from '../../../utils/phone';

const PAGE_SIZE = 25;

// Simplified creation forms: required operational fields + status + phone
// (Phase 2: every new registration must carry a valid, globally unique
// phone number; the backend enforces uniqueness). Other personal optionals
// (username/address/DOB/admission/parent-guardian) are not collected here;
// existing stored values are untouched. Login ID + initial password
// policy are the login credentials.
const emptyValues = {
  name: '',
  tradeId: '',
  rollNumber: '',
  status: 'Active',
  phone: '',
  email: '',
  password: '',
  confirmPassword: ''
};

export const StudentsPage = () => {
  const { user, can } = useAuth();
  const { allHolidays: extraHolidays } = useHolidays();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();

  const [date, setDate] = useState(params.get('date') || todayKey());
  const [search, setSearch] = useState(params.get('q') || '');
  const [status, setStatus] = useState(params.get('status') || '');
  // Student Section defaults to Unassigned Students for ADMIN/PRINCIPAL
  // (teachers keep their scoped all-trades default).
  const [tradeFilter, setTradeFilter] = useState(
    params.get('trade') || (user?.role === 'admin' || user?.role === 'principal' ? '__unassigned__' : ''),
  );
  const [page, setPage] = useState(1);

  const [rows, setRows] = useState([]);
  const [trades, setTrades] = useState([]);
  const [tradesLoading, setTradesLoading] = useState(false);
  const [tradesLoaded, setTradesLoaded] = useState(false);
  const [tradesError, setTradesError] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(emptyValues);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // Credentials for the immediate post-creation confirmation only. The
  // password is held in component memory, never persisted, and cleared when
  // the dialog closes or the page unmounts.
  const [createdCredentials, setCreatedCredentials] = useState(null);
  const [copyState, setCopyState] = useState('idle');

  const today = todayKey();
  const canMarkAttendance = can('attendance.create');
  const canAssign = can('student.assign');
  const canEdit = can('student.edit');
  const canCreate = can('student.create');
  const canDelete = can('student.delete');
  const [assignTarget, setAssignTarget] = useState(null);
  const [assignTradeId, setAssignTradeId] = useState('');
  const [assignError, setAssignError] = useState('');
  const [assignBusy, setAssignBusy] = useState(false);
  const [unassignTarget, setUnassignTarget] = useState(null);
  const [bulkTradeId, setBulkTradeId] = useState('');
  const [bulkStartRoll, setBulkStartRoll] = useState('');
  const [bulkEndRoll, setBulkEndRoll] = useState('');
  const [bulkPreview, setBulkPreview] = useState(null);
  const [markSelections, setMarkSelections] = useState({});
  const [markBusy, setMarkBusy] = useState(false);
  const [markError, setMarkError] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState('');

  // Trades load independently of the student list: a student-loading
  // failure must never discard successfully loaded trades (the create/
  // edit dropdowns depend on them), and vice versa.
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
    if (user?.role === 'student') {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError('');
    const [studentResult, tradeResult] = await Promise.allSettled([
      studentService.getStudents(),
      tradeService.getTrades()
    ]);
    if (tradeResult.status === 'fulfilled') {
      setTrades(tradeResult.value);
      setTradesLoaded(true);
      setTradesError('');
    } else {
      setTradesError(tradeResult.reason?.message || 'Could not load trades.');
    }
    if (studentResult.status === 'rejected') {
      setLoadError(studentResult.reason?.message || 'Could not load students.');
      setLoading(false);
      return;
    }
    const list = studentResult.value;
    // Attendance enrichment must never block the student list itself
    // (e.g. TEACHER date-wide queries are not provable under rules and
    // fail with a rules evaluation error). Fall back to 'No record'.
    let attendanceRows = [];
    try {
      attendanceRows = await attendanceService.getAttendanceForDate(date, extraHolidays);
    } catch {
      attendanceRows = [];
    }

    const byId = new Map(attendanceRows.map((row) => [row.uid, row]));
    setRows(
      list.map((student) => ({
        ...student,
        attendanceStatus: byId.get(student.uid)?.status || 'No record'
      }))
    );
    setLoading(false);
  }, [date, extraHolidays, user?.role]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    setParams(
      {
        ...(search ? { q: search } : {}),
        ...(status ? { status } : {}),
        ...(tradeFilter ? { trade: tradeFilter } : {}),
        ...(date !== today ? { date } : {})
      },
      { replace: true }
    );
    setPage(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, status, tradeFilter, date]);

  const tradeById = useMemo(() => new Map(trades.map((t) => [t.code, t])), [trades]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (status && row.status !== status) return false;
      if (tradeFilter === '__unassigned__' && row.tradeId) return false;
      if (tradeFilter && tradeFilter !== '__unassigned__' && row.tradeId !== tradeFilter) return false;
      if (q) {
        const haystack = `${row.name} ${row.rollNumber} ${row.email} ${row.username || ''} ${row.tradeId}`;
        if (!haystack.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [rows, search, status, tradeFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pageRows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  // Daily attendance marking (TEACHER for assigned students, ADMIN):
  // defaults come from the already-loaded status for the selected date;
  // the backend re-enforces scope + duplicate prevention authoritatively.
  const selectionFor = (row) =>
    markSelections[row.uid] ||
    (row.attendanceStatus === 'Present'
      ? 'PRESENT'
      : row.attendanceStatus === 'Late'
        ? 'LATE'
        : row.attendanceStatus === 'Absent'
          ? 'ABSENT'
          : 'PRESENT');

  const setSelectionForAll = (status) => {
    setMarkSelections((current) => {
      const next = { ...current };
      filtered.forEach((row) => {
        next[row.uid] = status;
      });
      return next;
    });
  };

  const submitMarkAttendance = async () => {
    setMarkError('');
    setNotice('');
    const records = filtered.map((row) => ({
      studentUid: row.uid,
      status: selectionFor(row)
    }));
    if (!records.length) {
      setMarkError('No students to mark for the current filter.');
      return;
    }
    setMarkBusy(true);
    try {
      const result = await attendanceService.markAttendance(date, records);
      const processed = result?.processed?.length ?? records.length;
      const skipped = result?.skipped?.length ?? 0;
      setNotice(
        `Attendance saved for ${date}: ${processed} recorded` +
          (skipped ? `, ${skipped} skipped (already marked)` : '') +
          '.'
      );
      load();
    } catch (err) {
      setMarkError(err.message || 'Could not save attendance.');
    } finally {
      setMarkBusy(false);
    }
  };

  // Refetch/validate trades immediately before opening the form so the
  // Trade dropdown never renders stale or empty data from a failed
  // earlier load.
  const openCreate = async () => {
    await refreshTrades();
    // Default to unassigned: admin may optionally pick a Trade here,
    // or assign later from the Unassigned Students view.
    setEditing(null);
    setForm({ ...emptyValues });
    setFormError('');
    setShowForm(true);
  };

  const openEdit = async (row, e) => {
    e?.stopPropagation();
    await refreshTrades();
    setEditing(row.uid);
    setForm({
      name: row.name,
      tradeId: row.tradeId,
      rollNumber: row.rollNumber,
      status: row.status,
      phone: row.phone || '',
      email: row.email || ''
    });
    setFormError('');
    setShowForm(true);
  };

  const changeTrade = (tradeId) => {
    setForm((current) => ({ ...current, tradeId }));
  };

  const submitForm = async () => {
    setFormError('');
    setNotice('');

    if (!editing && !form.name.trim()) return setFormError('Name is required.');
    if (!editing && !form.tradeId) {
      return setFormError('Trade is required to create a student account. A Login ID ({RollNumber}{Trade}@LMIT) cannot be generated without a trade.');
    }
    if (!form.rollNumber.trim()) return setFormError('Roll number is required.');
    if (!/^[0-9]+$/.test(form.rollNumber.trim())) {
      return setFormError('Roll Number must contain digits only (0–9).');
    }
    // Phase 2: phone is required for new registrations; on edit it is
    // optional (existing students may have none on file) but must be valid
    // when supplied. The server enforces global uniqueness authoritatively.
    if (!editing && !form.phone?.trim()) return setFormError(PHONE_REQUIRED_MESSAGE);
    if (form.phone?.trim() && !isValidPhoneInput(form.phone)) {
      return setFormError(PHONE_INVALID_MESSAGE);
    }
    // Phase 7 Correction: email is entered manually (never generated) and
    // is required for new students; validated whenever supplied on edit.
    if (!editing && !form.email?.trim()) {
      return setFormError('Email is required. Enter the student\u2019s email address.');
    }
    if (form.email?.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      return setFormError('Enter a valid email address.');
    }
    // Login ID (ROLL+TRADE@LMIT) and the fixed initial password are
    // generated by the service/backend; no email/password entry is needed.

    setSubmitting(true);
    try {
      if (editing) {
        const result = await studentService.updateStudent(editing, {
          ...form,
          previousStatus: undefined
        });
        setNotice(
          [result.notice, result.warning].filter(Boolean).join(' ') || 'Student updated.'
        );
      } else {
        const result = await studentService.createStudent(form);
        setCreatedCredentials({
          name: result.name || form.name,
          email: result.email || form.email,
          // Backend-generated credentials from the successful response —
          // never hard-coded in the frontend.
          loginId: result.loginId || '',
          password: result.initialPassword || '',
          profileWarning: result.profileWarning || ''
        });
        // Clear the password from form state as soon as the account exists;
        // it is only displayed in the transient confirmation dialog below.
        setForm(emptyValues);
        setNotice('');
      }
      setShowForm(false);
      load();
    } catch (err) {
      setFormError(err.message || 'Could not save the student.');
    } finally {
      setSubmitting(false);
    }
  };

  const closeCredentials = () => {
    setCreatedCredentials(null);
    setCopyState('idle');
  };

  const copyCredentials = async () => {
    if (!createdCredentials) return;
    const text = buildCredentialText({
      name: createdCredentials.name,
      email: createdCredentials.email,
      username: createdCredentials.loginId,
      password: createdCredentials.password
    });
    try {
      await navigator.clipboard.writeText(text);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setSubmitting(true);
    try {
      await studentService.deleteStudent(deleteTarget.uid, deleteTarget.rollNumber);
      setDeleteTarget(null);
      setNotice(
        `Student ${deleteTarget.name} was permanently deleted. Historical attendance records were preserved.`
      );
      load();
    } catch (err) {
      setNotice(err.message || 'Could not delete the student.');
    } finally {
      setSubmitting(false);
    }
  };

  const openAssign = (row) => {
    setAssignTarget(row);
    setAssignTradeId('');
    setAssignError('');
  };

  const confirmAssign = async () => {
    if (!assignTarget || !assignTradeId) return;
    setAssignBusy(true);
    setAssignError('');
    try {
      const result = await studentService.assignStudentToTrade(assignTarget.uid, assignTradeId);
      setNotice(result.notice || `Student assigned to ${assignTradeId}.`);
      setAssignTarget(null);
      load();
    } catch (err) {
      setAssignError(err.message || 'Could not assign the student.');
    } finally {
      setAssignBusy(false);
    }
  };

  const confirmUnassign = async () => {
    if (!unassignTarget) return;
    setAssignBusy(true);
    setAssignError('');
    try {
      const result = await studentService.unassignStudent(unassignTarget.uid);
      setNotice(result.notice || 'Student returned to the unassigned section.');
      setUnassignTarget(null);
      load();
    } catch (err) {
      setAssignError(err.message || 'Could not remove the student from the trade.');
    } finally {
      setAssignBusy(false);
    }
  };

  const bulkRangePayload = () => ({
    tradeId: bulkTradeId,
    startRoll: bulkStartRoll.trim(),
    endRoll: bulkEndRoll.trim(),
  });

  const validateBulkRange = () => {
    if (!bulkTradeId) return 'Select a trade.';
    if (!/^[0-9]+$/.test(bulkStartRoll.trim()) || !/^[0-9]+$/.test(bulkEndRoll.trim())) {
      return 'Roll Number must contain digits only (0–9).';
    }
    if (BigInt(bulkStartRoll.trim()) > BigInt(bulkEndRoll.trim())) {
      return 'Starting Roll Number must be less than or equal to Ending Roll Number.';
    }
    return '';
  };

  const previewBulkAssign = async () => {
    const validationError = validateBulkRange();
    setBulkError('');
    setBulkPreview(null);
    if (validationError) return setBulkError(validationError);
    setBulkBusy(true);
    try {
      const preview = await studentService.previewBulkAssignByRollRange(bulkRangePayload());
      setBulkPreview(preview);
    } catch (err) {
      setBulkError(err.message || 'Could not preview matching students.');
    } finally {
      setBulkBusy(false);
    }
  };

  const confirmBulkAssign = async () => {
    if (!bulkPreview) return;
    setBulkBusy(true);
    setBulkError('');
    try {
      const result = await studentService.assignStudentsByRollRange(bulkRangePayload());
      setNotice(
        `Assigned ${result.assignedCount} student(s) to ${result.tradeId}.` +
          (result.skipped?.length ? ` Skipped ${result.skipped.length} (see list below).` : ''),
      );
      setBulkPreview({ ...bulkPreview, matched: [], matchedCount: 0, skipped: result.skipped || [] });
      load();
    } catch (err) {
      setBulkError(err.message || 'Could not assign students.');
    } finally {
      setBulkBusy(false);
    }
  };

  const columns = [
    {
      key: 'name',
      label: 'Student',
      sortable: true,
      render: (row) => (
        <span style={{ fontWeight: 600, color: 'var(--navy)' }}>{row.name}</span>
      )
    },
    { key: 'rollNumber', label: 'Roll number', sortable: true },
    // Phase 8: TEACHERS never see student Login IDs (credential identifiers);
    // the backend also strips loginId from teacher-facing responses.
    ...(user?.role === 'teacher'
      ? []
      : [{ key: 'loginId', label: 'Login ID', sortable: true, render: (row) => row.loginId || '—' }]),
    {
      key: 'tradeId',
      label: 'Trade',
      sortable: true,
      render: (row) => {
        const trade = tradeById.get(row.tradeId);
        return trade ? `${row.tradeId} — ${trade.name}` : row.tradeId || '—';
      }
    },
    {
      key: 'attendanceStatus',
      label: 'Attendance',
      sortable: true,
      render: (row) => <StatusPill status={row.attendanceStatus} />
    },
    {
      key: 'status',
      label: 'Account',
      sortable: true,
      render: (row) => <StatusPill status={row.status} />
    },
    ...(canEdit || canDelete || canAssign
      ? [
          {
            key: 'actions',
            label: 'Actions',
            render: (row) => (
              <span className="row-actions" onClick={(e) => e.stopPropagation()}>
                {canEdit && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={`Edit ${row.name}`}
                    onClick={(e) => openEdit(row, e)}
                  >
                    <Pencil size={13} /> Edit
                  </button>
                )}
                {canAssign && !row.tradeId && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={`Assign ${row.name} to a trade`}
                    onClick={(e) => {
                      e.stopPropagation();
                      openAssign(row);
                    }}
                  >
                    <UserRoundCheck size={13} /> Assign to Trade
                  </button>
                )}
                {canAssign && row.tradeId && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={`Remove ${row.name} from trade`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setAssignError('');
                      setUnassignTarget(row);
                    }}
                  >
                    <UserRoundCheck size={13} /> Remove from Trade
                  </button>
                )}
                {canDelete && (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    aria-label={`Delete ${row.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setDeleteTarget(row);
                    }}
                  >
                    <Trash2 size={13} /> Delete
                  </button>
                )}
              </span>
            )
          }
        ]
      : [])
  ];

  if (user?.role === 'student') {
    return (
      <div className="card" style={{ padding: 28, textAlign: 'center' }}>
        <h2 style={{ color: 'var(--navy)', marginTop: 0 }}>My Attendance</h2>
        <p style={{ color: 'var(--muted)' }}>View your personal attendance record.</p>
        <Link className="btn btn-primary" to={`/students/${user.studentId || ''}`}>
          Open my record
        </Link>
      </div>
    );
  }

  return (
    <div>
      <div className="page-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1>Students</h1>
          <p>
            {filtered.length} students · attendance for {date}
            {user?.role === 'teacher' ? ' · scoped to your assigned trade' : ''}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {canCreate && (
            <Button variant="primary" onClick={openCreate}>
              <Plus size={15} /> Add student
            </Button>
          )}
          {user?.role === 'admin' && (
            <NavLink
              className="btn"
              to="/import-students"
              title="Import Students from Excel or CSV"
              style={{ whiteSpace: 'nowrap' }}
            >
              Import Students
            </NavLink>
          )}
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
          <button type="button" className="btn btn-sm" onClick={load} style={{ marginLeft: 8 }}>
            Retry
          </button>
        </div>
      )}

      <div className="filters">
        <div className="f-item search">
          <label htmlFor="student-search">Search</label>
          <SearchBar value={search} onChange={setSearch} placeholder="Search by name, roll or email…" />
        </div>
        <div className="f-item">
          <label htmlFor="trade-filter">Trade</label>
          <select id="trade-filter" className="input" value={tradeFilter} onChange={(e) => setTradeFilter(e.target.value)}>
            <option value="__unassigned__">Unassigned students</option>
            <option value="">All trades</option>
            {trades.map((trade) => (
              <option key={trade.code} value={trade.code}>
                {trade.code} — {trade.name}
              </option>
            ))}
          </select>
        </div>
        <div className="f-item">
          <label htmlFor="date-filter">Attendance date</label>
          <input
            id="date-filter"
            className="input"
            type="date"
            max={today}
            value={date}
            onChange={(e) => setDate(e.target.value || today)}
          />
        </div>
        <div className="f-item">
          <label htmlFor="status-filter">Account status</label>
          <select id="status-filter" className="input" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            <option>Active</option>
            <option>Inactive</option>
            <option>Suspended</option>
          </select>
        </div>
      </div>

      {canAssign && (
        <div className="card" style={{ padding: '20px 22px', marginBottom: 16 }}>
          <h3 className="section-title">Bulk Assign by Roll Number Range</h3>
          <p className="section-sub">
            Assigns eligible unassigned students whose Roll Numbers fall in the inclusive range to the
            selected Trade. Preview first — nothing moves students already in another trade.
          </p>
          {bulkError && (
            <div className="error-banner" role="alert" style={{ marginTop: 12 }}>{bulkError}</div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12, marginTop: 12 }}>
            <Select label="Trade" name="bulkTrade" value={bulkTradeId} onChange={(e) => { setBulkTradeId(e.target.value); setBulkPreview(null); }}>
              <option value="">Select trade</option>
              {trades.map((t) => (
                <option key={t.code} value={t.code}>{t.code} — {t.name}</option>
              ))}
            </Select>
            <Input label="Starting Roll Number" name="bulkStart" value={bulkStartRoll} onChange={(e) => setBulkStartRoll(e.target.value)} placeholder="e.g. 1" />
            <Input label="Ending Roll Number" name="bulkEnd" value={bulkEndRoll} onChange={(e) => setBulkEndRoll(e.target.value)} placeholder="e.g. 100" />
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
            <Button onClick={previewBulkAssign} disabled={bulkBusy}>
              {bulkBusy ? 'Working…' : 'Preview Students'}
            </Button>
            {bulkPreview && (
              <Button variant="primary" onClick={confirmBulkAssign} disabled={bulkBusy || !bulkPreview.matchedCount}>
                Assign {bulkPreview.matchedCount} Student(s)
              </Button>
            )}
          </div>
          {bulkPreview && (
            <div style={{ marginTop: 14 }}>
              <p style={{ margin: '0 0 8px' }}>
                <strong>{bulkPreview.matchedCount}</strong> student(s) will be assigned to{' '}
                <strong>{bulkPreview.tradeId}</strong> for rolls{' '}
                {bulkPreview.startRoll}–{bulkPreview.endRoll}.
                {bulkPreview.truncated ? ' Preview truncated at scan limit.' : ''}
              </p>
              {bulkPreview.matched?.length > 0 && (
                <p style={{ margin: '0 0 8px', color: 'var(--muted)', fontSize: 13 }}>
                  {bulkPreview.matched.slice(0, 20).map((m) => `${m.rollNumber} (${m.name})`).join(', ')}
                  {bulkPreview.matched.length > 20 ? ` and ${bulkPreview.matched.length - 20} more…` : ''}
                </p>
              )}
              {bulkPreview.skipped?.length > 0 && (
                <div>
                  <p style={{ margin: '0 0 4px', fontWeight: 600 }}>Skipped ({bulkPreview.skipped.length})</p>
                  {bulkPreview.skipped.slice(0, 20).map((s) => (
                    <p key={s.uid} style={{ margin: '0 0 4px', color: 'var(--muted)', fontSize: 13 }}>
                      {s.rollNumber || s.uid} — {s.reason}
                    </p>
                  ))}
                  {bulkPreview.skipped.length > 20 && (
                    <p style={{ margin: 0, color: 'var(--muted)', fontSize: 13 }}>…and {bulkPreview.skipped.length - 20} more</p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {canMarkAttendance && !loading && filtered.length > 0 && (
        <div className="card" style={{ marginBottom: 16 }}>
          <h3 className="section-title" style={{ padding: '20px 22px 0' }}>
            Mark attendance — {date}
          </h3>
          <p className="section-sub" style={{ padding: '0 22px' }}>
            Applies to the {filtered.length} student(s) matching the current filters. Already-marked
            students are skipped by the backend and reported, never overwritten.
          </p>
          <div style={{ padding: '0 22px 20px' }}>
            {markError && (
              <div className="error-banner" role="alert" style={{ marginBottom: 12 }}>
                {markError}
              </div>
            )}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
              <Button type="button" onClick={() => setSelectionForAll('PRESENT')} disabled={markBusy}>
                Mark all Present
              </Button>
              <Button type="button" onClick={() => setSelectionForAll('ABSENT')} disabled={markBusy}>
                Mark all Absent
              </Button>
              <Button type="button" variant="primary" onClick={submitMarkAttendance} disabled={markBusy}>
                {markBusy ? 'Saving…' : 'Save attendance'}
              </Button>
            </div>
            <div style={{ display: 'grid', gap: 8 }}>
              {filtered.map((row) => (
                <label
                  key={row.uid}
                  style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}
                >
                  <span style={{ minWidth: 220 }}>
                    {row.name}
                    {row.rollNumber ? ` (${row.rollNumber})` : ''}
                  </span>
                  <select
                    className="input"
                    style={{ width: 160 }}
                    aria-label={`Attendance for ${row.name}`}
                    value={selectionFor(row)}
                    disabled={markBusy}
                    onChange={(e) =>
                      setMarkSelections((current) => ({ ...current, [row.uid]: e.target.value }))
                    }
                  >
                    <option value="PRESENT">Present</option>
                    <option value="ABSENT">Absent</option>
                    <option value="LATE">Late</option>
                  </select>
                  <span style={{ color: 'var(--muted)', fontSize: 12.5 }}>
                    Current: {row.attendanceStatus || 'No record'}
                  </span>
                </label>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="card">
        {loading ? (
          <Loader label="Loading students…" />
        ) : (
          <>
            <DataTable
              columns={columns}
              rows={pageRows}
              emptyMessage="No matching students found"
              onRowClick={(row) => navigate(`/students/${row.uid}`)}
            />
            <Pagination
              page={page}
              totalPages={totalPages}
              onChange={setPage}
              info={`Showing ${pageRows.length} of ${filtered.length} students`}
            />
          </>
        )}
      </div>

      <Modal
        open={showForm}
        onClose={() => !submitting && setShowForm(false)}
        title={editing ? 'Edit student' : 'Add student'}
        footer={
          <>
            <Button onClick={() => setShowForm(false)} disabled={submitting}>Cancel</Button>
            <Button variant="primary" onClick={submitForm} disabled={submitting}>
              {submitting ? 'Saving…' : editing ? 'Save changes' : 'Add student'}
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
          label="Full name"
          name="name"
          value={form.name}
          disabled={!!editing}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
          placeholder="Student name"
        />
        <div className="form-row">
          <Select
            label="Trade"
            name="tradeId"
            value={form.tradeId}
            onChange={(e) => changeTrade(e.target.value)}
          >
            <option value="">{tradesLoading ? 'Loading trades…' : editing ? 'Select trade' : 'Select trade (required)'}</option>
            {trades.map((trade) => (
              <option key={trade.code} value={trade.code}>
                {trade.code} — {trade.name}
              </option>
            ))}
          </Select>
          {tradesLoading && (
            <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: '6px 0 0' }}>Loading trades…</p>
          )}
          {!tradesLoading && tradesError && (
            <p style={{ color: '#b42318', fontSize: 12.5, margin: '6px 0 0' }}>
              Trades could not be loaded: {tradesError} Close and reopen this form to retry.
            </p>
          )}
          {!tradesLoading && !tradesError && tradesLoaded && !trades.length && (
            <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: '6px 0 0' }}>
              No trades available yet. Add a trade first.
            </p>
          )}
        </div>
        <div className="form-row">
          <Input
            label="Roll number"
            name="rollNumber"
            value={form.rollNumber}
            onChange={(e) => setForm({ ...form, rollNumber: e.target.value.toUpperCase() })}
            placeholder="e.g. RACS-001"
          />
          <Select
            label="Status"
            name="status"
            value={form.status}
            onChange={(e) => setForm({ ...form, status: e.target.value })}
          >
            <option>Active</option>
            <option>Inactive</option>
            <option>Suspended</option>
          </Select>
        </div>
        <Input
          label={editing ? 'Phone' : 'Phone *'}
          name="phone"
          value={form.phone || ''}
          onChange={(e) => setForm({ ...form, phone: e.target.value })}
          placeholder="Phone number"
        />
        <Input
          label={editing ? 'Email (ADMIN only)' : 'Email *'}
          name="email"
          value={form.email || ''}
          onChange={(e) => setForm({ ...form, email: e.target.value })}
          placeholder="Student email address"
        />
        {!editing && form.rollNumber.trim() && form.tradeId && (
          <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: '0 0 10px' }}>
            Login ID will be{' '}
            <strong>{`${form.rollNumber.trim().toUpperCase()}${form.tradeId.trim().toUpperCase()}@LMIT`}</strong> ·
            initial password policy: <strong>student</strong>
          </p>
        )}
        {editing ? (
          <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: 0 }}>
            The backend update API supports trade, roll number, status, phone and email (ADMIN only). The student&apos;s
            name is fixed at creation.
          </p>
        ) : (
          <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: 0 }}>
            Enter the student&apos;s email address manually above (it is never generated). The Login ID is generated from the roll number and trade. The account is created with
            the fixed initial password <strong>student</strong>; it is shown once after creation
            and is not stored in Firestore.
          </p>
        )}
      </Modal>

      <Modal
        open={!!createdCredentials}
        onClose={closeCredentials}
        title="Student account created"
        footer={
          <>
            <Button onClick={copyCredentials}>
              {copyState === 'copied' ? 'Copied' : 'Copy credentials'}
            </Button>
            <Button variant="primary" onClick={closeCredentials}>
              Done
            </Button>
          </>
        }
      >
        {createdCredentials && (
          <div>
            <p style={{ marginTop: 0 }}>
              <strong>{createdCredentials.name}</strong> can now sign in. Sign in using Login ID and Password.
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
                ['Name', createdCredentials.name],
                ['Login ID', createdCredentials.loginId],
                ['Password', createdCredentials.password]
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
              storage. Give these details to the student now; closing this dialog clears them from
              memory.
            </p>
            {copyState === 'copied' && (
              <p role="status" style={{ fontSize: 12.5, marginBottom: 0 }}>
                Copied to clipboard.
              </p>
            )}
            {copyState === 'failed' && (
              <p role="alert" style={{ fontSize: 12.5, marginBottom: 0 }}>
                Could not copy automatically. Select the text above and copy it manually.
              </p>
            )}
            {createdCredentials.profileWarning && (
              <div className="error-banner" role="alert" style={{ marginTop: 10, marginBottom: 0 }}>
                {createdCredentials.profileWarning}
              </div>
            )}
          </div>
        )}
      </Modal>


      <Modal
        open={!!deleteTarget}
        onClose={() => !submitting && setDeleteTarget(null)}
        title="Delete student permanently"
        footer={
          <>
            <Button onClick={() => setDeleteTarget(null)} disabled={submitting}>Cancel</Button>
            <Button variant="danger" onClick={confirmDelete} disabled={submitting}>
              <Trash2 size={14} style={{ verticalAlign: -2 }} /> {submitting ? 'Deleting…' : 'Delete permanently'}
            </Button>
          </>
        }
      >
        <p style={{ margin: '0 0 12px' }}>
          This permanently deletes the student record and login account. This cannot be undone.
          Historical attendance records are preserved.
        </p>
        <div className="kv-grid">
          <div className="kv"><div className="k">Student name</div><div className="v">{deleteTarget?.name || '—'}</div></div>
          <div className="kv"><div className="k">Roll number</div><div className="v">{deleteTarget?.rollNumber || '—'}</div></div>
          <div className="kv">
            <div className="k">Trade</div>
            <div className="v">
              {tradeById.get(deleteTarget?.tradeId)?.name
                ? `${deleteTarget.tradeId} — ${tradeById.get(deleteTarget.tradeId).name}`
                : deleteTarget?.tradeId || '—'}
            </div>
          </div>
        </div>
      </Modal>

      <Modal
        open={!!assignTarget}
        onClose={() => !assignBusy && setAssignTarget(null)}
        title="Assign student to trade"
        footer={
          <>
            <Button onClick={() => setAssignTarget(null)} disabled={assignBusy}>Cancel</Button>
            <Button variant="primary" onClick={confirmAssign} disabled={assignBusy || !assignTradeId}>
              <UserRoundCheck size={14} style={{ verticalAlign: -2 }} /> {assignBusy ? 'Assigning…' : 'Assign to Trade'}
            </Button>
          </>
        }
      >
        <p style={{ margin: '0 0 12px' }}>
          Assign <strong>{assignTarget?.name}</strong> (Roll {assignTarget?.rollNumber}) to the selected
          Trade. The student will move out of the Unassigned Students list into that Trade.
        </p>
        {assignError && !unassignTarget && (
          <div className="error-banner" role="alert" style={{ marginBottom: 12 }}>{assignError}</div>
        )}
        <Select label="Trade" name="assignTrade" value={assignTradeId} onChange={(e) => setAssignTradeId(e.target.value)}>
          <option value="">Select trade</option>
          {trades.map((t) => (
            <option key={t.code} value={t.code}>{t.code} — {t.name}</option>
          ))}
        </Select>
      </Modal>

      <Modal
        open={!!unassignTarget}
        onClose={() => !assignBusy && setUnassignTarget(null)}
        title="Remove student from trade"
        footer={
          <>
            <Button onClick={() => setUnassignTarget(null)} disabled={assignBusy}>Cancel</Button>
            <Button variant="danger" onClick={confirmUnassign} disabled={assignBusy}>
              {assignBusy ? 'Removing…' : 'Remove from Trade'}
            </Button>
          </>
        }
      >
        <p style={{ margin: '0 0 12px' }}>
          Remove <strong>{unassignTarget?.name}</strong> (Roll {unassignTarget?.rollNumber}) from{' '}
          <strong>{unassignTarget?.tradeId}</strong>?
          The student record is kept and returns to the Unassigned Students list. Historical attendance is preserved.
        </p>
        {assignError && unassignTarget && (
          <div className="error-banner" role="alert">{assignError}</div>
        )}
      </Modal>
    </div>
  );
};
