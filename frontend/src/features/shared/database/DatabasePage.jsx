import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { callFunction } from '../../../services/api';
import { tradeService } from '../../../services/tradeService';
import { batchService } from '../../../services/batchService';
import { DataTable } from '../../../components/common/DataTable';
import { SearchBar } from '../../../components/common/SearchBar';
import { StatusPill } from '../../../components/common/StatusPill';
import { Modal } from '../../../components/common/Modal';
import { Button } from '../../../components/common/Button';
import { Input, Select } from '../../../components/common/Input';
import { Loader } from '../../../components/common/Loader';
import { StatCard } from '../../../components/common/StatCard';

const PAGE_SIZE = 20;

const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'students', label: 'Students' },
  { key: 'teachers', label: 'Teachers' },
  { key: 'trades', label: 'Trades' },
  { key: 'batches', label: 'Batches' },
  { key: 'attendance_records', label: 'Attendance' },
  { key: 'audit_logs', label: 'Audit Logs' },
  { key: 'device_registrations', label: 'Devices' }
];

const COLUMNS = {
  students: [
    { key: 'name', label: 'Student' },
    { key: 'rollNumber', label: 'Roll number' },
    { key: 'loginId', label: 'Login ID' },
    { key: 'tradeId', label: 'Trade' },
    { key: 'batchId', label: 'Batch' },
    { key: 'status', label: 'Account', render: (r) => <StatusPill status={r.status || 'Active'} /> }
  ],
  teachers: [
    { key: 'name', label: 'Teacher' },
    { key: 'teacherId', label: 'Teacher ID', render: (r) => r.teacherId || '—' },
    { key: 'loginId', label: 'Login ID', render: (r) => r.loginId || '—' },
    { key: 'joiningYear', label: 'Joining year', render: (r) => r.joiningYear ?? '—' },
    { key: 'tradeId', label: 'Trade' },
    { key: 'status', label: 'Account', render: (r) => <StatusPill status={r.status || 'Active'} /> }
  ],
  trades: [
    { key: 'code', label: 'Code' },
    { key: 'name', label: 'Name' },
    { key: 'level', label: 'Level' },
    { key: 'capacity', label: 'Capacity', render: (r) => r.capacity ?? '—' },
    { key: 'status', label: 'Status', render: (r) => <StatusPill status={r.status || 'Active'} /> }
  ],
  batches: [
    { key: 'name', label: 'Batch' },
    { key: 'tradeId', label: 'Trade' },
    { key: 'academicYear', label: 'Academic year' },
    { key: 'status', label: 'Status', render: (r) => <StatusPill status={r.status || 'Active'} /> }
  ],
  attendance_records: [
    { key: 'date', label: 'Date' },
    { key: 'studentName', label: 'Student' },
    { key: 'rollNumber', label: 'Roll number' },
    { key: 'tradeId', label: 'Trade' },
    { key: 'batchId', label: 'Batch' },
    { key: 'status', label: 'Attendance', render: (r) => <StatusPill status={r.status} /> },
    { key: 'checkInTime', label: 'In', render: (r) => r.checkInTime || '—' },
    { key: 'checkOutTime', label: 'Out', render: (r) => r.checkOutTime || '—' },
    { key: 'source', label: 'Source' }
  ],
  audit_logs: [
    { key: 'createdAt', label: 'Time', render: (r) => (r.createdAt ? String(r.createdAt).slice(0, 19).replace('T', ' ') : '—') },
    { key: 'action', label: 'Action' },
    { key: 'actorUid', label: 'Actor' },
    { key: 'targetUid', label: 'Target', render: (r) => r.targetUid || '—' }
  ],
  device_registrations: [
    { key: 'id', label: 'Device' },
    { key: 'name', label: 'Name', render: (r) => r.name || '—' },
    { key: 'purpose', label: 'Purpose', render: (r) => r.purpose || '—' },
    { key: 'isActive', label: 'Status', render: (r) => <StatusPill status={r.isActive ? 'Active' : 'Inactive'} /> },
    { key: 'location', label: 'Location', render: (r) => r.location || '—' }
  ]
};

const emptyFilters = { status: '', tradeId: '', batchId: '', date: '', rollNumber: '' };

export const DatabasePage = () => {
  const [tab, setTab] = useState('overview');
  const [overview, setOverview] = useState(null);
  const [overviewError, setOverviewError] = useState('');
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [filters, setFilters] = useState(emptyFilters);
  const [tradeOptions, setTradeOptions] = useState([]);
  const [batchOptions, setBatchOptions] = useState([]);
  const [detail, setDetail] = useState(null);

  const loadOverview = useCallback(async () => {
    setOverviewError('');
    try {
      setOverview(await callFunction('getDatabaseOverview', {}));
    } catch (err) {
      setOverviewError(err.message || 'Could not load database overview.');
    }
  }, []);

  useEffect(() => {
    loadOverview();
    Promise.all([tradeService.getTrades(), batchService.getBatches()])
      .then(([trades, batches]) => {
        setTradeOptions(trades);
        setBatchOptions(batches);
      })
      .catch(() => {});
  }, [loadOverview]);

  useEffect(() => {
    const t = setTimeout(() => setAppliedSearch(search.trim()), 400);
    return () => clearTimeout(t);
  }, [search]);

  const loadRecords = useCallback(async () => {
    if (tab === 'overview') return;
    setLoading(true);
    setError('');
    try {
      const params = { collection: tab, page, pageSize: PAGE_SIZE };
      if (appliedSearch) params.search = appliedSearch;
      if (filters.status) params.status = filters.status;
      if (filters.tradeId) params.tradeId = filters.tradeId;
      if (filters.batchId) params.batchId = filters.batchId;
      if (tab === 'attendance_records' && filters.date) params.date = filters.date;
      if (tab === 'attendance_records' && filters.rollNumber.trim()) {
        params.rollNumber = filters.rollNumber.trim();
      }
      const data = await callFunction('listDatabaseRecords', params);
      setRows(data.rows || []);
      setTotal(data.total || 0);
      setHasMore(Boolean(data.hasMore));
      setTruncated(Boolean(data.truncated));
    } catch (err) {
      setRows([]);
      setTotal(0);
      setHasMore(false);
      setError(err.message || 'Could not load records.');
    } finally {
      setLoading(false);
    }
  }, [tab, page, appliedSearch, filters]);

  useEffect(() => {
    loadRecords();
  }, [loadRecords]);

  const switchTab = (key) => {
    setTab(key);
    setPage(1);
    setSearch('');
    setAppliedSearch('');
    setFilters(emptyFilters);
    setDetail(null);
  };

  const setFilter = (key, value) => {
    setFilters((f) => ({ ...f, [key]: value }));
    setPage(1);
  };

  const refresh = () => {
    loadOverview();
    if (tab !== 'overview') loadRecords();
  };

  const isAttendance = tab === 'attendance_records';
  const showTradeFilter = ['students', 'teachers', 'batches', 'attendance_records'].includes(tab);
  const showBatchFilter = ['students', 'teachers', 'attendance_records'].includes(tab);
  const showStatusFilter = tab !== 'audit_logs' && tab !== 'overview' && tab !== 'device_registrations';

  return (
    <div>
      <div className="page-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1>Database</h1>
          <p>Read-only live inspection of institute records · refreshed on demand</p>
        </div>
        <Button onClick={refresh}>
          <RefreshCw size={15} /> Refresh
        </Button>
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
        {TABS.map((t) => (
          <Button
            key={t.key}
            variant={tab === t.key ? 'primary' : undefined}
            onClick={() => switchTab(t.key)}
          >
            {t.label}
          </Button>
        ))}
      </div>

      {tab === 'overview' && (
        <>
          {overviewError && (
            <div className="error-banner" role="alert">
              {overviewError}
              <Button size="sm" onClick={loadOverview} style={{ marginLeft: 8 }}>Retry</Button>
            </div>
          )}
          {!overview && !overviewError ? (
            <Loader label="Loading database overview…" />
          ) : overview ? (
            <>
              <div className="grid-kpi" style={{ gridTemplateColumns: 'repeat(3,1fr)', marginBottom: 16 }}>
                <StatCard label="Students" value={overview.students} sub={`${overview.studentsActive} active · ${overview.studentsInactive} inactive`} />
                <StatCard label="Teachers" value={overview.teachers} sub={`${overview.teachersActive} active · ${overview.teachersInactive} inactive`} />
                <StatCard label="Attendance records" value={overview.attendanceRecords} sub="all dates" />
                <StatCard label="Trades" value={overview.trades} sub="institute trades" />
                <StatCard label="Batches" value={overview.batches} sub="class batches" />
                <StatCard label="Audit log entries" value={overview.auditLogs} sub={`${overview.usersActive} active · ${overview.usersInactive} inactive accounts`} />
              </div>
              <div className="card" style={{ padding: '18px 20px' }}>
                <h3 className="section-title">Latest database activity</h3>
                {overview.latestActivity?.length ? (
                  <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {overview.latestActivity.map((log) => (
                      <div key={log.id} style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 13 }}>
                        <span style={{ color: 'var(--muted)', minWidth: 150 }}>
                          {log.createdAt ? String(log.createdAt).slice(0, 19).replace('T', ' ') : '—'}
                        </span>
                        <strong>{log.action}</strong>
                        <span style={{ color: 'var(--muted)' }}>{log.details}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p style={{ color: 'var(--muted)', marginTop: 8 }}>No activity recorded yet.</p>
                )}
              </div>
            </>
          ) : null}
        </>
      )}

      {tab !== 'overview' && (
        <>
          <div className="filters" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end', marginBottom: 12 }}>
            {!isAttendance && (
              <div className="f-item search">
                <label htmlFor="db-search">Search</label>
                <SearchBar value={search} onChange={setSearch} placeholder="Search records…" />
              </div>
            )}
            {isAttendance && (
              <>
                <Input label="Date" name="dbDate" type="date" value={filters.date} onChange={(e) => setFilter('date', e.target.value)} />
                <Input label="Roll number" name="dbRoll" value={filters.rollNumber} onChange={(e) => setFilter('rollNumber', e.target.value.toUpperCase())} placeholder="e.g. 001" />
              </>
            )}
            {showTradeFilter && (
              <Select label="Trade" name="dbTrade" value={filters.tradeId} onChange={(e) => setFilter('tradeId', e.target.value)}>
                <option value="">All trades</option>
                {tradeOptions.map((t) => (
                  <option key={t.code} value={t.code}>{t.code}</option>
                ))}
              </Select>
            )}
            {showBatchFilter && (
              <Select label="Batch" name="dbBatch" value={filters.batchId} onChange={(e) => setFilter('batchId', e.target.value)}>
                <option value="">All batches</option>
                {batchOptions.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </Select>
            )}
            {showStatusFilter && (
              <Select label="Status" name="dbStatus" value={filters.status} onChange={(e) => setFilter('status', e.target.value)}>
                <option value="">All statuses</option>
                {isAttendance ? (
                  <>
                    <option value="PRESENT">Present</option>
                    <option value="ABSENT">Absent</option>
                    <option value="LATE">Late</option>
                    <option value="HALF_DAY">Half Day</option>
                  </>
                ) : (
                  <>
                    <option value="ACTIVE">Active</option>
                    <option value="INACTIVE">Inactive</option>
                    <option value="SUSPENDED">Suspended</option>
                  </>
                )}
              </Select>
            )}
          </div>

          {error && (
            <div className="error-banner" role="alert">
              {error}
              <Button size="sm" onClick={loadRecords} style={{ marginLeft: 8 }}>Retry</Button>
            </div>
          )}
          {truncated && (
            <div className="error-banner" role="status">
              Showing the first {total} matching records (scan limit reached). Narrow the filters to see more.
            </div>
          )}

          <div className="card">
            {loading ? (
              <Loader label="Loading records…" />
            ) : (
              <DataTable
                columns={COLUMNS[tab]}
                rows={rows}
                emptyMessage="No records found"
                onRowClick={(row) => setDetail(row)}
              />
            )}
          </div>

          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 14, flexWrap: 'wrap' }}>
            <Button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1 || loading}>
              Previous
            </Button>
            <span style={{ color: 'var(--muted)', fontSize: 13 }}>
              Page {page} · {total} record{total === 1 ? '' : 's'}
            </span>
            <Button onClick={() => setPage((p) => p + 1)} disabled={!hasMore || loading}>
              Next
            </Button>
          </div>
        </>
      )}

      <Modal
        open={Boolean(detail)}
        onClose={() => setDetail(null)}
        title="Record details"
        footer={<Button variant="primary" onClick={() => setDetail(null)}>Close</Button>}
      >
        {detail && (
          <div className="kv-grid">
            {Object.entries(detail).map(([key, value]) => (
              <div className="kv" key={key}>
                <div className="k">{key}</div>
                <div className="v">{value === null || value === undefined || value === '' ? '—' : String(value)}</div>
              </div>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
};
