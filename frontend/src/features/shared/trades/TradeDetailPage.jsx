import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Download, Pencil, Trash2 } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { useHolidays } from '../../../contexts/HolidayContext';
import { attendanceService } from '../../../services/attendanceService';
import { batchService } from '../../../services/batchService';
import { tradeService } from '../../../services/tradeService';
import { studentService } from '../../../services/studentService';
import { DataTable } from '../../../components/common/DataTable';
import { StatusPill } from '../../../components/common/StatusPill';
import { StatCard } from '../../../components/common/StatCard';
import { Button } from '../../../components/common/Button';
import { Modal } from '../../../components/common/Modal';
import { Input, Select } from '../../../components/common/Input';
import { Loader } from '../../../components/common/Loader';
import { todayKey, fmtDate } from '../../../utils/dateUtils';
import { downloadCsv, INSTITUTE } from '../../../utils/csv';
import { downloadTradeCredentials } from '../../../services/credentialExport';

export const TradeDetailPage = () => {
  const { code } = useParams();
  const { user, can } = useAuth();
  const { extraHolidays } = useHolidays();
  const navigate = useNavigate();

  const [trade, setTrade] = useState(null);
  const [batches, setBatches] = useState([]);
  const [rows, setRows] = useState([]);
  const [date, setDate] = useState(todayKey());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notFound, setNotFound] = useState(false);
  const [credNotice, setCredNotice] = useState('');
  const [credBusy, setCredBusy] = useState('');
  const [trades, setTrades] = useState([]);
  const [editTarget, setEditTarget] = useState(null);
  const [editForm, setEditForm] = useState({ name: '', rollNumber: '', tradeId: '', batchId: '' });
  const [editError, setEditError] = useState('');
  const [editBusy, setEditBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteError, setDeleteError] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);

  const canEdit = can('student.edit');
  const canDelete = can('student.delete');

  const today = todayKey();

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const found = await tradeService.getTradeByCode(code);
      if (!found) {
        setNotFound(true);
        return;
      }
      // Teachers may only open the trade assigned to them.
      if (user?.role === 'teacher' && !(user.trades || []).includes(found.code)) {
        setNotFound(true);
        return;
      }
      setTrade(found);

      const [all, batchList, tradeList] = await Promise.all([
        attendanceService.getAttendanceForDate(date, extraHolidays),
        user?.role === 'student' ? Promise.resolve([]) : batchService.getBatches(),
        tradeService.getTrades()
      ]);
      setRows(all.filter((row) => row.tradeId === found.code));
      setBatches(batchList);
      setTrades(tradeList);
    } catch (err) {
      if (err.code === 'permission-denied' || err.code === 'not-found') {
        setNotFound(true);
      } else {
        setLoadError(err.message || 'Could not load this trade.');
      }
    } finally {
      setLoading(false);
    }
  }, [code, date, extraHolidays, user]);

  useEffect(() => {
    load();
  }, [load]);

  const batchById = useMemo(() => new Map(batches.map((batch) => [batch.id, batch])), [batches]);

  const present = rows.filter((row) => row.status === 'Present').length;
  const absent = rows.filter((row) => row.status === 'Absent').length;
  const late = rows.filter((row) => row.status === 'Late').length;

  const exportCsv = () => {
    const header = [INSTITUTE, '', `Trade attendance — ${trade?.code}`, `Date: ${date}`, ''];
    const cols = ['Name', 'Roll Number', 'Batch', 'Status'];
    const body = rows.map((row) => [
      row.name,
      row.rollNumber,
      batchById.get(row.batchId)?.name || row.batchId,
      row.status
    ]);
    downloadCsv(`trade-${code}-${date}.csv`, [...header, cols, ...body]);
  };

  const onDownloadCredentials = async (kind) => {
    setCredBusy(kind);
    setCredNotice('');
    try {
      const count = await downloadTradeCredentials(kind, code);
      setCredNotice(
        `${kind === 'teacher' ? 'Teacher' : 'Student'} credentials downloaded for ${code} (${count} row(s)). The password column shows the configured initial-password policy.`
      );
    } catch (err) {
      setCredNotice(err.message || 'Could not download credentials.');
    } finally {
      setCredBusy('');
    }
  };

  if (notFound) {
    return (
      <div className="card" style={{ padding: 32, textAlign: 'center' }}>
        <h2 style={{ color: 'var(--navy)' }}>Trade not found</h2>
        <p style={{ color: 'var(--muted)' }}>This trade does not exist or is not assigned to you.</p>
        <button type="button" className="btn btn-primary" onClick={() => navigate('/trades')}>
          Back to Trades
        </button>
      </div>
    );
  }

  if (loading && !trade) return <Loader label="Loading trade…" />;

  const openEdit = (row, e) => {
    e?.stopPropagation();
    setEditTarget(row);
    setEditForm({
      name: row.name || '',
      rollNumber: row.rollNumber || '',
      tradeId: row.tradeId || '',
      batchId: row.batchId || '',
    });
    setEditError('');
  };

  const changeEditTrade = (tradeId) => {
    setEditForm((current) => {
      if (!tradeId) return { ...current, tradeId: '', batchId: '' };
      const selected = batches.find(
        (batch) => batch.id === current.batchId && (!batch.tradeId || batch.tradeId === tradeId),
      );
      const fallback = batches.find((batch) => !batch.tradeId || batch.tradeId === tradeId);
      return { ...current, tradeId, batchId: selected?.id || fallback?.id || '' };
    });
  };

  const submitEdit = async () => {
    if (!editTarget) return;
    if (!editForm.name.trim()) return setEditError('Name is required.');
    if (!editForm.rollNumber.trim()) return setEditError('Roll number is required.');
    if (!/^[0-9]+$/.test(editForm.rollNumber.trim())) {
      return setEditError('Roll Number must contain digits only (0–9).');
    }
    if (!editForm.tradeId || !editForm.batchId) {
      return setEditError('Select both Trade and Batch. Removing a student from a trade is done from the Student Section.');
    }
    setEditBusy(true);
    setEditError('');
    try {
      const result = await studentService.updateStudent(editTarget.uid, {
        name: editForm.name.trim(),
        rollNumber: editForm.rollNumber.trim(),
        tradeId: editForm.tradeId,
        batchId: editForm.batchId,
      });
      setCredNotice(result.notice || 'Student updated.');
      setEditTarget(null);
      load();
    } catch (err) {
      setEditError(err.message || 'Could not update the student.');
    } finally {
      setEditBusy(false);
    }
  };

  const confirmDeleteStudent = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    setDeleteError('');
    try {
      await studentService.deleteStudent(deleteTarget.uid, deleteTarget.rollNumber);
      setCredNotice(`Student ${deleteTarget.name} was permanently deleted. Historical attendance records were preserved.`);
      setDeleteTarget(null);
      load();
    } catch (err) {
      setDeleteError(err.message || 'Could not delete the student.');
    } finally {
      setDeleteBusy(false);
    }
  };

  const columns = [
    {
      key: 'name',
      label: 'Student',
      sortable: true,
      render: (row) => <span style={{ fontWeight: 600, color: 'var(--navy)' }}>{row.name}</span>
    },
    { key: 'rollNumber', label: 'Roll number', sortable: true },
    { key: 'loginId', label: 'LOGIN ID', sortable: true, render: (row) => row.loginId || '—' },
    {
      key: 'batchId',
      label: 'Batch',
      render: (row) => batchById.get(row.batchId)?.name || row.batchId || '—'
    },
    {
      key: 'status',
      label: 'Attendance',
      sortable: true,
      render: (row) => <StatusPill status={row.status} />
    },
    ...(canEdit || canDelete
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
                {canDelete && (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    aria-label={`Delete ${row.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setDeleteError('');
                      setDeleteTarget(row);
                    }}
                  >
                    <Trash2 size={13} /> Delete
                  </button>
                )}
              </span>
            ),
          },
        ]
      : [])
  ];

  return (
    <div>
      <button type="button" className="btn btn-sm" onClick={() => navigate('/trades')} style={{ marginBottom: 14 }}>
        <ArrowLeft size={14} /> Back to Trades
      </button>

      <div className="page-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1>
            {trade?.code} – {trade?.level || '—'}{' '}
            <span style={{ color: 'var(--muted)', fontSize: 15 }}>({trade?.code})</span>
          </h1>
          <p>{trade?.name}</p>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <StatusPill status={trade?.status || 'Active'} />
            <span className="pill pill-holiday">
              Capacity {trade?.currentEnrollment ?? 0}/{trade?.capacity ?? '—'}
            </span>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
          <div>
            <label className="field" htmlFor="trade-date">
              Date
            </label>
            <input
              id="trade-date"
              className="input"
              type="date"
              max={today}
              value={date}
              onChange={(e) => setDate(e.target.value || today)}
              style={{ width: 170 }}
            />
          </div>
          {can('student.export') && (
            <Button onClick={exportCsv}>
              <Download size={15} /> Export CSV
            </Button>
          )}
          {can('credentials.export') && (
            <Button onClick={() => onDownloadCredentials('student')} disabled={credBusy === 'student'}>
              <Download size={15} /> Student credentials
            </Button>
          )}
        </div>
      </div>

      {credNotice && (
        <div className="error-banner" role="status" style={{ background: '#e6f7ef', borderColor: '#bfe6d2', color: '#138454' }}>
          {credNotice}
        </div>
      )}
      {loadError && <div className="error-banner" role="alert">{loadError}</div>}

      <div className="grid-kpi" style={{ gridTemplateColumns: 'repeat(4,1fr)', marginBottom: 16 }}>
        <StatCard label="Students in trade" value={trade?.currentEnrollment ?? rows.length} sub={fmtDate(date)} />
        <StatCard label="Present" value={present} accent="#138454" />
        <StatCard label="Absent" value={absent} accent="#c33e49" />
        <StatCard label="Late" value={late} accent="#c2410c" />
      </div>

      <div className="card">
        {loading ? (
          <Loader label="Loading students…" />
        ) : (
          <DataTable columns={columns} rows={rows} emptyMessage="No students in this trade" onRowClick={(row) => navigate(`/students/${row.uid}`)} />
        )}
      </div>

      <Modal
        open={!!editTarget}
        onClose={() => !editBusy && setEditTarget(null)}
        title="Edit student"
        footer={
          <>
            <Button onClick={() => setEditTarget(null)} disabled={editBusy}>Cancel</Button>
            <Button variant="primary" onClick={submitEdit} disabled={editBusy}>
              {editBusy ? 'Saving…' : 'Save changes'}
            </Button>
          </>
        }
      >
        {editError && (
          <div className="error-banner" role="alert" style={{ marginBottom: 12 }}>{editError}</div>
        )}
        <Input
          label="Full name"
          name="editName"
          value={editForm.name}
          onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
          placeholder="Student name"
        />
        <div className="form-row">
          <Input
            label="Roll number"
            name="editRoll"
            value={editForm.rollNumber}
            onChange={(e) => setEditForm({ ...editForm, rollNumber: e.target.value })}
            placeholder="Digits only"
          />
        </div>
        <div className="form-row">
          <Select label="Trade" name="editTrade" value={editForm.tradeId} onChange={(e) => changeEditTrade(e.target.value)}>
            <option value="">Select trade</option>
            {trades.map((t) => (
              <option key={t.code} value={t.code}>{t.code} — {t.name}</option>
            ))}
          </Select>
          <Select label="Batch" name="editBatch" value={editForm.batchId} disabled={!editForm.tradeId} onChange={(e) => setEditForm({ ...editForm, batchId: e.target.value })}>
            <option value="">{editForm.tradeId ? 'Select batch' : 'Select trade first'}</option>
            {batches.filter((b) => !editForm.tradeId || !b.tradeId || b.tradeId === editForm.tradeId).map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </Select>
        </div>
        <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: 0 }}>
          Changing Trade/Batch transfers this student. Their Login ID updates to the new
          Roll+Trade format; attendance history is preserved. To make a student unassigned,
          use Remove from Trade in the Student Section.
        </p>
      </Modal>

      <Modal
        open={!!deleteTarget}
        onClose={() => !deleteBusy && setDeleteTarget(null)}
        title="Delete student permanently"
        footer={
          <>
            <Button onClick={() => setDeleteTarget(null)} disabled={deleteBusy}>Cancel</Button>
            <Button variant="danger" onClick={confirmDeleteStudent} disabled={deleteBusy}>
              <Trash2 size={14} style={{ verticalAlign: -2 }} /> {deleteBusy ? 'Deleting…' : 'Delete permanently'}
            </Button>
          </>
        }
      >
        <p style={{ margin: '0 0 12px' }}>
          This permanently deletes the student record and login account. This cannot be undone.
          Historical attendance records are preserved.
        </p>
        {deleteError && (
          <div className="error-banner" role="alert" style={{ marginBottom: 12 }}>{deleteError}</div>
        )}
        <div className="kv-grid">
          <div className="kv"><div className="k">Student name</div><div className="v">{deleteTarget?.name || '—'}</div></div>
          <div className="kv"><div className="k">Roll number</div><div className="v">{deleteTarget?.rollNumber || '—'}</div></div>
          <div className="kv"><div className="k">Login ID</div><div className="v">{deleteTarget?.loginId || '—'}</div></div>
          <div className="kv"><div className="k">Trade</div><div className="v">{deleteTarget?.tradeId || '—'}</div></div>
          <div className="kv"><div className="k">Batch</div><div className="v">{batchById.get(deleteTarget?.batchId)?.name || deleteTarget?.batchId || '—'}</div></div>
        </div>
      </Modal>
    </div>
  );
};
