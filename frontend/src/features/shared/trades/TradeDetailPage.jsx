import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Download } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { useHolidays } from '../../../contexts/HolidayContext';
import { attendanceService } from '../../../services/attendanceService';
import { batchService } from '../../../services/batchService';
import { tradeService } from '../../../services/tradeService';
import { DataTable } from '../../../components/common/DataTable';
import { StatusPill } from '../../../components/common/StatusPill';
import { StatCard } from '../../../components/common/StatCard';
import { Button } from '../../../components/common/Button';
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

      const [all, batchList] = await Promise.all([
        attendanceService.getAttendanceForDate(date, extraHolidays),
        user?.role === 'student' ? Promise.resolve([]) : batchService.getBatches()
      ]);
      setRows(all.filter((row) => row.tradeId === found.code));
      setBatches(batchList);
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
    }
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
    </div>
  );
};
