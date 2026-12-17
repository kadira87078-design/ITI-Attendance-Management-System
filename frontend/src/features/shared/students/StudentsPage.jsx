import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Download, Plus, Trash2, Pencil, Upload, UserRoundCheck } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { useHolidays } from '../../../contexts/HolidayContext';
import { attendanceService } from '../../../services/attendanceService';
import { batchService } from '../../../services/batchService';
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
import { downloadCsv, INSTITUTE } from '../../../utils/csv';
import { buildCredentialText } from '../../../utils/credentials';
import {
  buildImportPreview,
  buildImportTemplateRows,
  buildSingleImportPreview,
  buildStudentExportRows,
  parseCsvText
} from '../../../utils/studentImport';

const PAGE_SIZE = 25;

// Simplified creation forms: required operational fields + status only.
// Personal optionals (username/address/DOB/admission/parent-guardian/phone)
// are no longer collected here; backend tolerates their absence and
// existing stored values are untouched. Login ID + initial password
// policy are the login credentials.
const emptySingleValues = {
  name: '',
  rollNumber: '',
  tradeId: '',
  batchId: '',
  status: 'Active',
  deviceUserId: ''
};

const emptyValues = {
  name: '',
  tradeId: '',
  batchId: '',
  rollNumber: '',
  status: 'Active',
  email: '',
  password: '',
  confirmPassword: ''
};

export const StudentsPage = () => {
  const { user, can } = useAuth();
  const { extraHolidays } = useHolidays();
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
  const [batchFilter, setBatchFilter] = useState(params.get('batch') || '');
  const [page, setPage] = useState(1);

  const [rows, setRows] = useState([]);
  const [trades, setTrades] = useState([]);
  const [batches, setBatches] = useState([]);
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
  const [showImport, setShowImport] = useState(false);
  const [importPreview, setImportPreview] = useState(null);
  const [importResults, setImportResults] = useState(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState('');
  const [importTab, setImportTab] = useState('bulk');
  const [singleForm, setSingleForm] = useState(emptySingleValues);
  const [importUpsert, setImportUpsert] = useState(false);
  const importFileRef = useRef(null);

  const singleBatchOptions = useMemo(
    () =>
      batches.filter(
        (batch) => !singleForm.tradeId || !batch.tradeId || batch.tradeId === singleForm.tradeId
      ),
    [batches, singleForm.tradeId]
  );

  const singlePreview = useMemo(
    () => buildSingleImportPreview(singleForm, { trades, batches }),
    [singleForm, trades, batches]
  );

  const activePreview = importTab === 'single' ? singlePreview : importPreview;

  const today = todayKey();
  const canAssign = can('student.assign');
  const canEdit = can('student.edit');
  const canCreate = can('student.create');
  const canDelete = can('student.delete');
  const canExport = can('student.export');
  const [assignTarget, setAssignTarget] = useState(null);
  const [assignTradeId, setAssignTradeId] = useState('');
  const [assignBatchId, setAssignBatchId] = useState('');
  const [assignError, setAssignError] = useState('');
  const [assignBusy, setAssignBusy] = useState(false);
  const [unassignTarget, setUnassignTarget] = useState(null);
  const [bulkTradeId, setBulkTradeId] = useState('');
  const [bulkBatchId, setBulkBatchId] = useState('');
  const [bulkStartRoll, setBulkStartRoll] = useState('');
  const [bulkEndRoll, setBulkEndRoll] = useState('');
  const [bulkPreview, setBulkPreview] = useState(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState('');

  const load = useCallback(async () => {
    if (user?.role === 'student') {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError('');
    try {
      const [list, tradeList, batchList] = await Promise.all([
        studentService.getStudents(),
        tradeService.getTrades(),
        batchService.getBatches()
      ]);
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
      setTrades(tradeList);
      setBatches(batchList);
    } catch (err) {
      setLoadError(err.message || 'Could not load students.');
    } finally {
      setLoading(false);
    }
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
        ...(batchFilter ? { batch: batchFilter } : {}),
        ...(date !== today ? { date } : {})
      },
      { replace: true }
    );
    setPage(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, status, tradeFilter, batchFilter, date]);

  const tradeById = useMemo(() => new Map(trades.map((t) => [t.code, t])), [trades]);
  const batchById = useMemo(() => new Map(batches.map((b) => [b.id, b])), [batches]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (status && row.status !== status) return false;
      if (tradeFilter === '__unassigned__' && row.tradeId) return false;
      if (tradeFilter && tradeFilter !== '__unassigned__' && row.tradeId !== tradeFilter) return false;
      if (batchFilter && row.batchId !== batchFilter) return false;
      if (q) {
        const haystack = `${row.name} ${row.rollNumber} ${row.email} ${row.username || ''} ${row.tradeId} ${row.batchId}`;
        if (!haystack.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [rows, search, status, tradeFilter, batchFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pageRows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const batchOptions = useMemo(
    () =>
      batches.filter(
        (batch) => !batch.tradeId || !form.tradeId || batch.tradeId === form.tradeId
      ),
    [batches, form.tradeId]
  );

  const openCreate = () => {
    // Default to unassigned: admin may optionally pick Trade+Batch here,
    // or assign later from the Unassigned Students view.
    setEditing(null);
    setForm({ ...emptyValues });
    setFormError('');
    setShowForm(true);
  };

  const openEdit = (row, e) => {
    e?.stopPropagation();
    setEditing(row.uid);
    setForm({
      name: row.name,
      tradeId: row.tradeId,
      batchId: row.batchId,
      rollNumber: row.rollNumber,
      status: row.status
    });
    setFormError('');
    setShowForm(true);
  };

  const changeTrade = (tradeId) => {
    if (!tradeId) {
      setForm((current) => ({ ...current, tradeId: '', batchId: '' }));
      return;
    }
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

  const submitForm = async () => {
    setFormError('');
    setNotice('');

    if (!editing && !form.name.trim()) return setFormError('Name is required.');
    if (!form.rollNumber.trim()) return setFormError('Roll number is required.');
    if (!/^[0-9]+$/.test(form.rollNumber.trim())) {
      return setFormError('Roll Number must contain digits only (0–9).');
    }
    if (Boolean(form.tradeId) !== Boolean(form.batchId)) {
      return setFormError('Select both Trade and Batch, or leave both blank for an unassigned student.');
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
          username: result.loginId || result.username || form.username,
          password: 'students',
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
    const text = buildCredentialText(createdCredentials);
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

  const exportTitleRow = () => [INSTITUTE, '', 'Student register', `Attendance date: ${date}`, ''];

  const exportCsv = () => {
    if (!filtered.length) {
      setNotice('No students match the current filters to export.');
      return;
    }
    try {
      const { headers, rows } = buildStudentExportRows(filtered, batches);
      downloadCsv(`students-${date}.csv`, [exportTitleRow(), headers, ...rows]);
    } catch (err) {
      setLoadError(err.message || 'Export failed.');
    }
  };

  const exportExcel = async () => {
    if (!filtered.length) {
      setNotice('No students match the current filters to export.');
      return;
    }
    try {
      const XLSX = await import('xlsx');
      const { headers, rows } = buildStudentExportRows(filtered, batches);
      const sheet = XLSX.utils.aoa_to_sheet([exportTitleRow(), headers, ...rows]);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, sheet, 'Students');
      XLSX.writeFile(workbook, `students-${date}.xlsx`);
    } catch (err) {
      setLoadError(err.message || 'Export failed.');
    }
  };

  const downloadTemplateCsv = () => {
    try {
      downloadCsv('student-import-template.csv', buildImportTemplateRows(trades, batches));
    } catch (err) {
      setImportError(err.message || 'Could not generate the template.');
    }
  };

  const downloadTemplateExcel = async () => {
    try {
      const XLSX = await import('xlsx');
      const sheet = XLSX.utils.aoa_to_sheet(buildImportTemplateRows(trades, batches));
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, sheet, 'Template');
      XLSX.writeFile(workbook, 'student-import-template.xlsx');
    } catch (err) {
      setImportError(err.message || 'Could not generate the template.');
    }
  };

  const openImport = () => {
    setShowImport(true);
    setImportPreview(null);
    setImportResults(null);
    setImportError('');
    setImportTab('bulk');
    setSingleForm(emptySingleValues);
    setImportUpsert(false);
  };

  const parseImportFile = async (file) => {
    if (!file) return;
    setImportError('');
    setImportResults(null);
    setImportPreview(null);
    try {
      let rows;
      if (/\.xlsx$/i.test(file.name)) {
        const XLSX = await import('xlsx');
        const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        rows = XLSX.utils
          .sheet_to_json(sheet, { header: 1, defval: '' })
          .map((row) => row.map((value) => String(value ?? '')));
      } else {
        rows = parseCsvText(await file.text());
      }
      // Trades/batches may still be loading (slow production reads) or may
      // have failed during page load; always preview against fresh lists
      // instead of the possibly-empty page state.
      let activeTrades = trades;
      let activeBatches = batches;
      if (!activeTrades.length || !activeBatches.length) {
        const [freshTrades, freshBatches] = await Promise.all([
          activeTrades.length ? Promise.resolve(activeTrades) : tradeService.getTrades(),
          activeBatches.length ? Promise.resolve(activeBatches) : batchService.getBatches()
        ]);
        activeTrades = freshTrades;
        activeBatches = freshBatches;
        setTrades(freshTrades);
        setBatches(freshBatches);
      }
      const preview = buildImportPreview(rows, { trades: activeTrades, batches: activeBatches });
      if (preview.error) {
        setImportError(preview.error);
        return;
      }
      setImportPreview(preview);
    } catch (err) {
      setImportError(err.message || 'Could not read that file.');
    } finally {
      if (importFileRef.current) importFileRef.current.value = '';
    }
  };

  const confirmImport = async () => {
    if (!activePreview?.readyStudents.length) return;
    setImportBusy(true);
    setImportError('');
    try {
      const students = activePreview.readyStudents.map(({ rowNumber, ...student }) => student);
      const result = await studentService.importStudents(
        students,
        importUpsert ? 'upsert' : 'create'
      );
      setImportResults(result);
      load();
    } catch (err) {
      setImportError(err.message || 'Import failed.');
    } finally {
      setImportBusy(false);
    }
  };

  const downloadImportErrors = () => {
    const rows = [['Row', 'Roll Number', 'Name', 'Status', 'Reason']];
    (activePreview?.entries || [])
      .filter((entry) => entry.previewStatus !== 'ready')
      .forEach((entry) =>
        rows.push([entry.rowNumber, entry.rollNumber, entry.name, entry.previewStatus, entry.reason])
      );
    const ready = activePreview?.readyStudents || [];
    (importResults?.results || [])
      .filter((result) => result.status !== 'created' && result.status !== 'updated')
      .forEach((result) =>
        rows.push([
          result.rowNumber ?? ready[result.index]?.rowNumber ?? '',
          result.rollNumber || ready[result.index]?.rollNumber || '',
          ready[result.index]?.name || '',
          result.status,
          result.reason || ''
        ])
      );
    downloadCsv('student-import-errors.csv', rows);
  };

  const openAssign = (row) => {
    setAssignTarget(row);
    setAssignTradeId('');
    setAssignBatchId('');
    setAssignError('');
  };

  const confirmAssign = async () => {
    if (!assignTarget || !assignTradeId || !assignBatchId) return;
    setAssignBusy(true);
    setAssignError('');
    try {
      const result = await studentService.assignStudentToTrade(assignTarget.uid, assignTradeId, assignBatchId);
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
    batchId: bulkBatchId,
    startRoll: bulkStartRoll.trim(),
    endRoll: bulkEndRoll.trim(),
  });

  const validateBulkRange = () => {
    if (!bulkTradeId) return 'Select a trade.';
    if (!bulkBatchId) return 'Select a batch.';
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
        `Assigned ${result.assignedCount} student(s) to ${result.tradeId} (${result.batchId}).` +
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
    { key: 'loginId', label: 'Login ID', sortable: true, render: (row) => row.loginId || '—' },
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
      key: 'batchId',
      label: 'Batch',
      sortable: true,
      render: (row) => batchById.get(row.batchId)?.name || row.batchId || '—'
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
            {user?.role === 'teacher' ? ' · scoped to your assigned trade/batch' : ''}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {canExport && (
            <Button onClick={exportCsv}>
              <Download size={15} /> Export CSV
            </Button>
          )}
          {canExport && (
            <Button onClick={exportExcel}>
              <Download size={15} /> Export Excel
            </Button>
          )}
          {canCreate && (
            <Button onClick={openImport} disabled={loading}>
              <Upload size={15} /> Import students
            </Button>
          )}
          {canCreate && (
            <Button variant="primary" onClick={openCreate}>
              <Plus size={15} /> Add student
            </Button>
          )}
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
          <label htmlFor="batch-filter">Batch</label>
          <select id="batch-filter" className="input" value={batchFilter} onChange={(e) => setBatchFilter(e.target.value)}>
            <option value="">All batches</option>
            {batches.map((batch) => (
              <option key={batch.id} value={batch.id}>
                {batch.name}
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
            Assigns eligible **unassigned** students whose Roll Numbers fall in the inclusive range to the
            selected Trade/Batch. Preview first — nothing moves students already in another trade.
          </p>
          {bulkError && (
            <div className="error-banner" role="alert" style={{ marginTop: 12 }}>{bulkError}</div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12, marginTop: 12 }}>
            <Select label="Trade" name="bulkTrade" value={bulkTradeId} onChange={(e) => { setBulkTradeId(e.target.value); setBulkBatchId(''); setBulkPreview(null); }}>
              <option value="">Select trade</option>
              {trades.map((t) => (
                <option key={t.code} value={t.code}>{t.code} — {t.name}</option>
              ))}
            </Select>
            <Select label="Batch" name="bulkBatch" value={bulkBatchId} disabled={!bulkTradeId} onChange={(e) => { setBulkBatchId(e.target.value); setBulkPreview(null); }}>
              <option value="">{bulkTradeId ? 'Select batch' : 'Select trade first'}</option>
              {batches.filter((b) => !bulkTradeId || !b.tradeId || b.tradeId === bulkTradeId).map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </Select>
            <Input label="Starting Roll Number" name="bulkStart" value={bulkStartRoll} onChange={(e) => setBulkStartRoll(e.target.value)} placeholder="e.g. 1" />
            <Input label="Ending Roll Number" name="bulkEnd" value={bulkEndRoll} onChange={(e) => setBulkEndRoll(e.target.value)} placeholder="e.g. 100" />
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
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
                <strong>{bulkPreview.tradeId} ({bulkPreview.batchId})</strong> for rolls{' '}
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
        {!batches.length && (
          <div className="error-banner" role="alert">
            No batches exist yet. <Link to="/batches">Create a batch</Link> before adding students.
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
            <option value="">{editing ? 'Select trade' : 'Unassigned (no trade)'}</option>
            {trades.map((trade) => (
              <option key={trade.code} value={trade.code}>
                {trade.code} — {trade.name}
              </option>
            ))}
          </Select>
          <Select
            label="Batch"
            name="batchId"
            value={form.batchId}
            disabled={!form.tradeId}
            onChange={(e) => setForm({ ...form, batchId: e.target.value })}
          >
            <option value="">{form.tradeId ? 'Select batch' : 'No batch (unassigned)'}</option>
            {batchOptions.map((batch) => (
              <option key={batch.id} value={batch.id}>
                {batch.name}
              </option>
            ))}
          </Select>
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
        {!editing && form.rollNumber.trim() && form.tradeId && (
          <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: '0 0 10px' }}>
            Login ID will be{' '}
            <strong>{`${form.rollNumber.trim().toUpperCase()}${form.tradeId.trim().toUpperCase()}@LMIT`}</strong> ·
            initial password policy: <strong>students</strong>
          </p>
        )}
        {editing ? (
          <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: 0 }}>
            The backend update API supports trade, batch, roll number and status. The student&apos;s
            name is fixed at creation.
          </p>
        ) : (
          <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: 0 }}>
            The login email and username are entered when the account is created.
            The password entered here is used for the Firebase Auth account.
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
              <strong>{createdCredentials.name}</strong> can now sign in with either the email
              address or the username below.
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
                ['Email', createdCredentials.email],
                ['Username', createdCredentials.username],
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
        open={showImport}
        onClose={() => !importBusy && setShowImport(false)}
        title="Import students"
        footer={
          importResults ? (
            <Button onClick={() => setShowImport(false)}>Close</Button>
          ) : (
            <>
              <Button onClick={() => setShowImport(false)} disabled={importBusy}>Cancel</Button>
              <Button
                variant="primary"
                onClick={confirmImport}
                disabled={importBusy || !activePreview?.readyStudents.length}
              >
                {importBusy
                  ? 'Importing…'
                  : `Import ${activePreview?.summary.ready || 0} students`}
              </Button>
            </>
          )
        }
      >
        <p style={{ color: 'var(--muted)', fontSize: 12.5, marginTop: 0 }}>
          CSV or XLSX with columns <strong>Name, Roll Number, Trade, Batch</strong> (optional
          Status, Email, Device User ID). Trade accepts a trade code or name; Batch accepts a
          batch ID or name. If an Email column is present it must contain valid addresses; the
          login email itself is generated from the roll number. Accounts are provisioned by the
          trusted backend; created students must use “Forgot password” before first sign-in.
        </p>
        <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
          <Button variant={importTab === 'single' ? 'primary' : undefined} onClick={() => setImportTab('single')}>
            Single student
          </Button>
          <Button variant={importTab === 'bulk' ? 'primary' : undefined} onClick={() => setImportTab('bulk')}>
            Bulk file
          </Button>
        </div>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginBottom: 14 }}>
          <input
            type="checkbox"
            checked={importUpsert}
            onChange={(e) => setImportUpsert(e.target.checked)}
          />
          Update existing students by roll number (upsert non-empty fields)
        </label>
        {importTab === 'single' && (
          <div>
            <div className="form-row">
              <Input label="Full name *" name="singleName" value={singleForm.name} onChange={(e) => setSingleForm({ ...singleForm, name: e.target.value })} placeholder="Student name" />
              <Input label="Roll number *" name="singleRoll" value={singleForm.rollNumber} onChange={(e) => setSingleForm({ ...singleForm, rollNumber: e.target.value.toUpperCase() })} placeholder="Roll number" />
            </div>
            <div className="form-row">
              <Select label="Trade (optional)" name="singleTrade" value={singleForm.tradeId} onChange={(e) => setSingleForm({ ...singleForm, tradeId: e.target.value, batchId: '' })}>
                <option value="">Unassigned (no trade)</option>
                {trades.map((t) => (
                  <option key={t.code} value={t.code}>{t.code} — {t.name}</option>
                ))}
              </Select>
              <Select label="Batch (optional)" name="singleBatch" value={singleForm.batchId} disabled={!singleForm.tradeId} onChange={(e) => setSingleForm({ ...singleForm, batchId: e.target.value })}>
                <option value="">{singleForm.tradeId ? 'Select batch' : 'No batch (unassigned)'}</option>
                {singleBatchOptions.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </Select>
            </div>
            <div className="form-row">
              <Select label="Status" name="singleStatus" value={singleForm.status} onChange={(e) => setSingleForm({ ...singleForm, status: e.target.value })}>
                <option>Active</option>
                <option>Inactive</option>
                <option>Suspended</option>
              </Select>
            </div>
            <div className="form-row">
              <Input label="Device User ID (optional)" name="singleDeviceUserId" value={singleForm.deviceUserId} onChange={(e) => setSingleForm({ ...singleForm, deviceUserId: e.target.value })} placeholder="Optional" />
            </div>
          </div>
        )}
        {importTab === 'bulk' && (
          <>
        <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
          <Button onClick={downloadTemplateCsv}>Download CSV template</Button>
          <Button onClick={downloadTemplateExcel}>Download Excel template</Button>
        </div>
        {(!trades.length || !batches.length) && (
          <div className="error-banner" role="alert" style={{ marginBottom: 12 }}>
            {!trades.length &&
              'No trades exist yet. Create trades on the Trades page before importing. '}
            {!batches.length &&
              'No batches exist yet. Create batches on the Batches page before importing.'}
          </div>
        )}
        <div>
          <label htmlFor="student-import-file">Student file (.csv or .xlsx)</label>
          <input
            ref={importFileRef}
            id="student-import-file"
            type="file"
            accept=".csv,.xlsx"
            className="input"
            onChange={(e) => parseImportFile(e.target.files?.[0])}
          />
        </div>
          </>
        )}
        {importBusy && (
          <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: '8px 0 0' }}>
            Importing… on first use the free backend may take up to a minute to wake up. Please
            keep this page open.
          </p>
        )}
        {importError && (
          <div className="error-banner" role="alert" style={{ marginTop: 12 }}>
            {importError}
          </div>
        )}
        {activePreview && !importResults && activePreview.entries?.length > 0 && (
          <div style={{ marginTop: 14 }}>
            <p style={{ margin: '0 0 8px' }}>
              <strong>Preview:</strong> {activePreview.summary.total} rows ·{' '}
              {activePreview.summary.ready} ready · {activePreview.summary.invalid} invalid ·{' '}
              {activePreview.summary.duplicate} duplicate
            </p>
            <div style={{ maxHeight: 260, overflowY: 'auto' }}>
              <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left', padding: '4px 6px' }}>Row</th>
                    <th style={{ textAlign: 'left', padding: '4px 6px' }}>Roll</th>
                    <th style={{ textAlign: 'left', padding: '4px 6px' }}>Name</th>
                    <th style={{ textAlign: 'left', padding: '4px 6px' }}>Check</th>
                  </tr>
                </thead>
                <tbody>
                  {activePreview.entries.map((entry) => (
                    <tr key={entry.rowNumber}>
                      <td style={{ padding: '4px 6px' }}>{entry.rowNumber}</td>
                      <td style={{ padding: '4px 6px' }}>{entry.rollNumber}</td>
                      <td style={{ padding: '4px 6px' }}>{entry.name}</td>
                      <td style={{ padding: '4px 6px' }}>
                        {entry.previewStatus === 'ready' ? 'Ready' : entry.reason}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {importResults && (
          <div style={{ marginTop: 14 }}>
            <p style={{ margin: '0 0 8px' }}>
              <strong>Import complete:</strong> {importResults.summary?.total ?? 0} processed ·{' '}
              {importResults.summary?.created ?? 0} created ·{' '}
              {importResults.summary?.updated ?? 0} updated ·{' '}
              {importResults.summary?.duplicate ?? 0} duplicate ·{' '}
              {importResults.summary?.invalid ?? 0} invalid ·{' '}
              {importResults.summary?.failed ?? 0} failed
            </p>
            <div style={{ maxHeight: 260, overflowY: 'auto' }}>
              <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: 'left', padding: '4px 6px' }}>Row</th>
                    <th style={{ textAlign: 'left', padding: '4px 6px' }}>Roll</th>
                    <th style={{ textAlign: 'left', padding: '4px 6px' }}>Result</th>
                    <th style={{ textAlign: 'left', padding: '4px 6px' }}>Reason / Email</th>
                  </tr>
                </thead>
                <tbody>
                  {(importResults.results || []).map((result, idx) => (
                    <tr key={result.index ?? idx}>
                      <td style={{ padding: '4px 6px' }}>
                        {result.rowNumber ??
                          activePreview?.readyStudents[result.index]?.rowNumber ??
                          ''}
                      </td>
                      <td style={{ padding: '4px 6px' }}>
                        {result.rollNumber ||
                          activePreview?.readyStudents[result.index]?.rollNumber ||
                          ''}
                      </td>
                      <td style={{ padding: '4px 6px' }}>{result.status}</td>
                      <td style={{ padding: '4px 6px' }}>{result.reason || result.email || ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ marginTop: 10 }}>
              <Button onClick={downloadImportErrors}>Download error report</Button>
            </div>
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
          <div className="kv">
            <div className="k">Batch</div>
            <div className="v">{batchById.get(deleteTarget?.batchId)?.name || deleteTarget?.batchId || '—'}</div>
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
            <Button variant="primary" onClick={confirmAssign} disabled={assignBusy || !assignTradeId || !assignBatchId}>
              <UserRoundCheck size={14} style={{ verticalAlign: -2 }} /> {assignBusy ? 'Assigning…' : 'Assign to Trade'}
            </Button>
          </>
        }
      >
        <p style={{ margin: '0 0 12px' }}>
          Assign <strong>{assignTarget?.name}</strong> (Roll {assignTarget?.rollNumber}) to the selected
          Trade/Batch. The student will move out of the Unassigned Students list into that Trade/Batch.
        </p>
        {assignError && !unassignTarget && (
          <div className="error-banner" role="alert" style={{ marginBottom: 12 }}>{assignError}</div>
        )}
        <div className="form-row">
          <Select label="Trade" name="assignTrade" value={assignTradeId} onChange={(e) => { setAssignTradeId(e.target.value); setAssignBatchId(''); }}>
            <option value="">Select trade</option>
            {trades.map((t) => (
              <option key={t.code} value={t.code}>{t.code} — {t.name}</option>
            ))}
          </Select>
          <Select label="Batch" name="assignBatch" value={assignBatchId} disabled={!assignTradeId} onChange={(e) => setAssignBatchId(e.target.value)}>
            <option value="">{assignTradeId ? 'Select batch' : 'Select trade first'}</option>
            {batches.filter((b) => !assignTradeId || !b.tradeId || b.tradeId === assignTradeId).map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </Select>
        </div>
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
          <strong>{unassignTarget?.tradeId}</strong> ({batchById.get(unassignTarget?.batchId)?.name || unassignTarget?.batchId})?
          The student record is kept and returns to the Unassigned Students list. Historical attendance is preserved.
        </p>
        {assignError && unassignTarget && (
          <div className="error-banner" role="alert">{assignError}</div>
        )}
      </Modal>
    </div>
  );
};
