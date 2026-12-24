import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowUpRight, AirVent, Wrench, Zap, CircuitBoard, ArrowUpFromLine, MonitorSmartphone, Plus, Pencil, Power, Download, Trash2 } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { useHolidays } from '../../../contexts/HolidayContext';
import { reportService } from '../../../services/reportService';
import { tradeService } from '../../../services/tradeService';
import { Button } from '../../../components/common/Button';
import { Modal } from '../../../components/common/Modal';
import { Input, Select } from '../../../components/common/Input';
import { Loader } from '../../../components/common/Loader';
import { StatusPill } from '../../../components/common/StatusPill';
import { todayKey } from '../../../utils/dateUtils';
import { downloadTradeCredentials } from '../../../services/credentialExport';

const ICONS = {
  RAC: AirVent,
  Fitter: Wrench,
  Electrician: Zap,
  Electronic: CircuitBoard,
  Lift: ArrowUpFromLine,
  ITES: MonitorSmartphone
};

const iconFor = (code) => {
  if (String(code).startsWith('RAC')) return ICONS.RAC;
  if (String(code).startsWith('FIT')) return ICONS.Fitter;
  if (String(code).startsWith('EL')) return ICONS.Electrician;
  if (String(code).startsWith('ET')) return ICONS.Electronic;
  if (String(code).startsWith('LFT')) return ICONS.Lift;
  if (String(code).startsWith('IT')) return ICONS.ITES;
  return Wrench;
};

const emptyForm = {
  code: '',
  name: '',
  level: 'SR',
  capacity: 50,
  status: 'Active'
};

export const TradesPage = () => {
  const { user, can } = useAuth();
  const { allHolidays: extraHolidays } = useHolidays();
  const navigate = useNavigate();
  const [trades, setTrades] = useState([]);
  const [stats, setStats] = useState({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [permanentTarget, setPermanentTarget] = useState(null);
  const [permanentError, setPermanentError] = useState('');
  const [permanentBusy, setPermanentBusy] = useState(false);

  const canCreate = can('trade.create');
  const canEdit = can('trade.edit');
  const canDelete = can('trade.delete');
  const canPermanentDelete = can('trade.permanentDelete');
  const canExportCredentials = can('credentials.export');
  const [credBusy, setCredBusy] = useState('');
  const [showTeacherCredModal, setShowTeacherCredModal] = useState(false);
  const [teacherCredTradeCode, setTeacherCredTradeCode] = useState('');

  const onDownloadCredentials = async (kind, trade, event) => {
    if (event) event.stopPropagation();
    setCredBusy(`${trade.code}:${kind}`);
    try {
      const count = await downloadTradeCredentials(kind, trade.code);
      setNotice(
        `${kind === 'teacher' ? 'Teacher' : 'Student'} credentials downloaded for ${trade.code} (${count} row(s)). The password column shows the configured initial-password policy.`
      );
    } catch (err) {
      setNotice(err.message || 'Could not download credentials.');
    } finally {
      setCredBusy('');
    }
  };

  // Teacher credentials live in the page header (left of "Add trade"): the
  // export itself remains per-trade, so the header button opens a trade
  // picker and then reuses the exact same download path as before.
  const openTeacherCredModal = () => {
    setTeacherCredTradeCode((current) =>
      current && trades.some((t) => t.code === current) ? current : trades[0]?.code || ''
    );
    setShowTeacherCredModal(true);
  };

  const confirmTeacherCredDownload = async () => {
    const trade = trades.find((t) => t.code === teacherCredTradeCode);
    if (!trade) return;
    setShowTeacherCredModal(false);
    await onDownloadCredentials('teacher', trade);
  };
  const today = todayKey();

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const list = await tradeService.getTrades();
      // Per-trade attendance percentages are enrichment only: the
      // date-wide attendance query is not provable under Firestore rules
      // for TEACHER callers (rules evaluation error), so never let it
      // block the trade list itself.
      let dayStats = [];
      try {
        dayStats = await reportService.getTradeStatsForDate(today, extraHolidays);
      } catch {
        dayStats = [];
      }
      setTrades(list);
      const map = {};
      dayStats.forEach((stat) => {
        map[stat.code] = stat;
      });
      setStats(map);
    } catch (err) {
      setLoadError(err.message || 'Could not load trades.');
    } finally {
      setLoading(false);
    }
  }, [extraHolidays, today]);

  useEffect(() => {
    load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    setForm(emptyForm);
    setFormError('');
    setShowForm(true);
  };

  const openEdit = (trade, e) => {
    e?.stopPropagation();
    setEditing(trade.code);
    setForm({
      code: trade.code,
      name: trade.tradeName || trade.name,
      level: trade.level || 'SR',
      capacity: trade.capacity || 50,
      status: trade.status || 'Active'
    });
    setFormError('');
    setShowForm(true);
  };

  const submitForm = async () => {
    setFormError('');
    setNotice('');
    if (!form.code.trim() || !form.name.trim()) {
      setFormError('Code and trade name are required.');
      return;
    }
    if (!Number.isFinite(Number(form.capacity)) || Number(form.capacity) < 1) {
      setFormError('Capacity must be a positive number.');
      return;
    }

    setSubmitting(true);
    try {
      const result = editing
        ? await tradeService.updateTrade(editing, form)
        : await tradeService.createTrade(form);
      setNotice(result.notice || (editing ? 'Trade updated.' : 'Trade created.'));
      setShowForm(false);
      load();
    } catch (err) {
      setFormError(err.message || 'Could not save the trade.');
    } finally {
      setSubmitting(false);
    }
  };

  const confirmDeactivate = async () => {
    if (!deleteTarget) return;
    setSubmitting(true);
    try {
      await tradeService.deactivateTrade(deleteTarget.code);
      setDeleteTarget(null);
      setNotice(`Trade ${deleteTarget.code} was deactivated.`);
      load();
    } catch (err) {
      setNotice(err.message || 'Could not deactivate the trade.');
    } finally {
      setSubmitting(false);
    }
  };

  const confirmPermanentDelete = async () => {
    if (!permanentTarget) return;
    setPermanentBusy(true);
    setPermanentError('');
    try {
      const result = await tradeService.permanentDeleteTrade(
        permanentTarget.code,
        // Backend still verifies the trade code + references server-side;
        // the frontend passes the selected record's code (no typing).
        String(permanentTarget.code || '').trim().toUpperCase(),
      );
      setNotice(result.notice || `Trade ${permanentTarget.code} was permanently deleted.`);
      setPermanentTarget(null);
      load();
    } catch (err) {
      // Backend reference blocks (failed-precondition) are shown verbatim.
      setPermanentError(err.message || 'Could not permanently delete the trade.');
    } finally {
      setPermanentBusy(false);
    }
  };

  // Teachers and students only see the trade(s) recorded on their own
  // profile (students never see other trades or other students' trades).
  // For TEACHER: backend listTrades callable already scopes to assigned trades
  // via getTeacherScope (reading teacher_assignments). Do NOT filter client-side.
  const isTeacher = user?.role === 'teacher';
  const isStudent = user?.role === 'student';
  // Students still filter by their single assigned trade from profile.trades
  const myTrades = isStudent ? user.trades || [] : null;
  const myTradeCodes = isStudent ? myTrades ? myTrades.map((c) => String(c).trim().toUpperCase()) : null : null;
  const tradesArray = Array.isArray(trades) ? trades : [];
  // For TEACHER: backend listTrades callable already scopes to assigned trades
  // via getTeacherScope (reading teacher_assignments). Do NOT filter client-side.
  // For STUDENT: filter by their single assigned trade from profile.trades.
  const visibleTrades = isStudent && myTradeCodes
    ? tradesArray.filter((trade) => myTradeCodes.includes(String(trade.code).trim().toUpperCase()))
    : tradesArray;

  if (loading && !tradesArray.length) return <Loader label="Loading trades…" />;

  return (
    <div>
      <div className="page-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1>Trades</h1>
          <p>
            {visibleTrades.length} trades · attendance for {today}
            {(isTeacher || isStudent) && myTrades && myTrades.length ? ` · Showing your trade: ${myTrades.join(', ')}` : ''}
          </p>
        </div>
        {(canExportCredentials || canCreate) && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            {canExportCredentials && (
              <Button
                onClick={openTeacherCredModal}
                disabled={credBusy === `${teacherCredTradeCode}:teacher`}
                aria-label="Get Teacher Credentials"
              >
                <Download size={15} /> Get Teacher Credentials
              </Button>
            )}
            {canCreate && (
              <Button variant="primary" onClick={openCreate}>
                <Plus size={15} /> Add trade
              </Button>
            )}
          </div>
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

      {isTeacher && !visibleTrades.length && !loading ? (
        <div className="card" style={{ padding: 28, textAlign: 'center', color: 'var(--muted)' }}>
          No trade is assigned to you yet. Please contact the Principal.
        </div>
      ) : null}
      {isStudent && !visibleTrades.length && !loading ? (
        <div className="card" style={{ padding: 28, textAlign: 'center', color: 'var(--muted)' }}>
          No trade is assigned to you yet. Please contact your administrator for assistance.
        </div>
      ) : null}

      <div className="grid-trades">
        {visibleTrades.map((trade) => {
          const Icon = iconFor(trade.code);
          const stat = stats[trade.code];
          return (
            <div
              key={trade.code}
              className="card trade-card"
              role="button"
              tabIndex={0}
              aria-label={`Open ${trade.code} trade`}
              onClick={() => navigate(`/trades/${trade.code}`)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') navigate(`/trades/${trade.code}`);
              }}
            >
              <span className="t-arr">
                <ArrowUpRight size={18} />
              </span>
              <div className="t-icon">
                <Icon size={22} />
              </div>
              <div className="t-code">
                {trade.code} – {trade.level || '—'}
              </div>
              <div className="t-name">{trade.name || trade.tradeName}</div>
              <div className="t-meta">
                <span style={{ color: 'var(--muted)', fontSize: 13 }}>
                  {isStudent ? 'Your assigned trade' : `${trade.currentEnrollment}/${trade.capacity} enrolled`}
                </span>
                <span className="pill pill-present">{stat?.percent ?? 0}%</span>
              </div>
              <div style={{ marginTop: 6 }}>
                <StatusPill status={trade.status} />
              </div>
              {(canEdit || canDelete || canPermanentDelete || canExportCredentials) && (
                <div style={{ display: 'flex', gap: 6, marginTop: 12, flexWrap: 'wrap' }} onClick={(e) => e.stopPropagation()}>
                  {canEdit && (
                    <button type="button" className="btn btn-sm" aria-label={`Edit ${trade.code}`} onClick={(e) => openEdit(trade, e)}>
                      <Pencil size={13} /> Edit
                    </button>
                  )}
                  {canDelete && (
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      aria-label={`Deactivate ${trade.code}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setDeleteTarget(trade);
                      }}
                    >
                      <Power size={13} /> Deactivate
                    </button>
                  )}
                  {canPermanentDelete && (
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      aria-label={`Permanently delete ${trade.code}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setPermanentError('');
                        setPermanentTarget(trade);
                      }}
                    >
                      <Trash2 size={13} /> Delete permanently
                    </button>
                  )}
                  {canExportCredentials && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-label={`Download student credentials for ${trade.code}`}
                      disabled={credBusy === `${trade.code}:student`}
                      onClick={(e) => onDownloadCredentials('student', trade, e)}
                    >
                      Student credentials
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <Modal
        open={showTeacherCredModal}
        onClose={() => setShowTeacherCredModal(false)}
        title="Get Teacher Credentials"
        footer={
          <>
            <Button onClick={() => setShowTeacherCredModal(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={confirmTeacherCredDownload}
              disabled={!teacherCredTradeCode || credBusy === `${teacherCredTradeCode}:teacher`}
            >
              <Download size={15} /> Download
            </Button>
          </>
        }
      >
        <Select
          label="Trade"
          name="teacherCredTrade"
          value={teacherCredTradeCode}
          onChange={(e) => setTeacherCredTradeCode(e.target.value)}
        >
          <option value="">Select trade</option>
          {trades.map((trade) => (
            <option key={trade.code} value={trade.code}>
              {trade.code} — {trade.name}
            </option>
          ))}
        </Select>
        {!trades.length && (
          <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: '8px 0 0' }}>
            No trades available yet. Add a trade first.
          </p>
        )}
      </Modal>

      <Modal
        open={showForm}
        onClose={() => !submitting && setShowForm(false)}
        title={editing ? 'Edit trade' : 'Add trade'}
        footer={
          <>
            <Button onClick={() => setShowForm(false)} disabled={submitting}>Cancel</Button>
            <Button variant="primary" onClick={submitForm} disabled={submitting}>
              {submitting ? 'Saving…' : editing ? 'Save changes' : 'Add trade'}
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
          label="Trade code"
          name="code"
          value={form.code}
          disabled={!!editing}
          onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
          placeholder="e.g. RACS"
        />
        <div className="form-row">
          <Input
            label="Trade name"
            name="name"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder="Senior Refrigeration & Air Conditioning"
          />
          <Select label="Level" name="level" value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value })}>
            <option value="SR">SR</option>
            <option value="JR">JR</option>
            <option value="Foundation">Foundation</option>
          </Select>
        </div>
        <div className="form-row">
          <Input
            label="Capacity"
            name="capacity"
            type="number"
            min={1}
            value={form.capacity}
            onChange={(e) => setForm({ ...form, capacity: Number(e.target.value) })}
          />
          <Select label="Status" name="status" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
            <option>Active</option>
            <option>Inactive</option>
            <option>Suspended</option>
          </Select>
        </div>
        <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: 0 }}>
          Deactivating sets the status to Inactive and keeps the record and its students.
          Permanent deletion is a separate action and is blocked while anything references the trade.
        </p>
      </Modal>

      <Modal
        open={!!deleteTarget}
        onClose={() => !submitting && setDeleteTarget(null)}
        title="Deactivate trade"
        footer={
          <>
            <Button onClick={() => setDeleteTarget(null)} disabled={submitting}>Cancel</Button>
            <Button variant="danger" onClick={confirmDeactivate} disabled={submitting}>
              <Power size={14} style={{ verticalAlign: -2 }} /> {submitting ? 'Deactivating…' : 'Deactivate'}
            </Button>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          Deactivate <strong>{deleteTarget?.code}</strong> ({deleteTarget?.name})? Students remain
          attached, and the trade can be reactivated by editing its status.
        </p>
      </Modal>

      <Modal
        open={!!permanentTarget}
        onClose={() => !permanentBusy && setPermanentTarget(null)}
        title="Delete trade permanently"
        footer={
          <>
            <Button onClick={() => setPermanentTarget(null)} disabled={permanentBusy}>Cancel</Button>
            <Button
              variant="danger"
              onClick={confirmPermanentDelete}
              disabled={permanentBusy || !permanentTarget}
            >
              <Trash2 size={14} style={{ verticalAlign: -2 }} /> {permanentBusy ? 'Deleting…' : 'Delete permanently'}
            </Button>
          </>
        }
      >
        <p style={{ margin: '0 0 12px' }}>
          This permanently deletes the trade <strong>{permanentTarget?.code}</strong> ({permanentTarget?.name}).
          This cannot be undone. If any student, teacher, assignment, request, or historical
          attendance record still references this trade, deletion will be blocked — deactivate the trade
          instead. Historical attendance is never deleted.
        </p>
        {permanentError && (
          <div className="error-banner" role="alert" style={{ marginBottom: 12 }}>{permanentError}</div>
        )}
        <div className="kv-grid">
          <div className="kv"><div className="k">Record type</div><div className="v">Trade</div></div>
          <div className="kv"><div className="k">Trade code</div><div className="v">{permanentTarget?.code || '—'}</div></div>
          <div className="kv"><div className="k">Trade name</div><div className="v">{permanentTarget?.name || permanentTarget?.tradeName || '—'}</div></div>
          <div className="kv"><div className="k">Enrolled</div><div className="v">{permanentTarget?.currentEnrollment ?? '—'}</div></div>
        </div>
      </Modal>
    </div>
  );
};
