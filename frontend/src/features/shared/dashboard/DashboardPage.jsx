import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, CalendarDays, CheckCircle2, ClipboardList, GraduationCap } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { useHolidays } from '../../../contexts/HolidayContext';
import { useRequests } from '../../../contexts/RequestContext';
import { useNotifications } from '../../../contexts/NotificationContext';
import { attendanceService } from '../../../services/attendanceService';
import { toStudentAttendanceRows } from '../../../services/attendanceRecord';
import { DataTable } from '../../../components/common/DataTable';
import { reportService } from '../../../services/reportService';
import { studentService } from '../../../services/studentService';
import { StatCard } from '../../../components/common/StatCard';
import { Donut, DonutLegend } from '../../../components/common/Donut';
import { Calendar } from '../../../components/common/Calendar';
import { AttendanceChart } from '../../../components/charts/AttendanceChart';
import { StudentChart } from '../../../components/charts/StudentChart';
import { StatusPill } from '../../../components/common/StatusPill';
import { Loader } from '../../../components/common/Loader';
import { fmtDate, fmtShort, todayKey, monthKey, monthLabel, addDays, parseKey } from '../../../utils/dateUtils';
import { REQUEST_STATUSES } from '../../../constants/statuses';
import { Button } from '../../../components/common/Button';

export const DashboardPage = () => {
  const { user } = useAuth();
  const { allHolidays: extraHolidays, isHoliday, holidayInfo } = useHolidays();
  const { requests, decideRequest, pendingCount } = useRequests();
  const { push: pushNotification } = useNotifications();
  const navigate = useNavigate();

  const [selected, setSelected] = useState(todayKey());
  const [monthRef, setMonthRef] = useState(todayKey());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [summary, setSummary] = useState(null);
  const [allPerformance, setAllPerformance] = useState(null);
  const [ownMonth, setOwnMonth] = useState(null);
  const [monthPercent, setMonthPercent] = useState(null);
  const [tradeBars, setTradeBars] = useState([]);
  const [trend, setTrend] = useState([]);
  const [topBottom, setTopBottom] = useState({ top5: [], bottom5: [] });
  const [watchlist, setWatchlist] = useState([]);
  const [last7, setLast7] = useState([]);
  // Column balance (ported from origin/main dashboard-gap fix): measured at
  // natural height; when columns differ by more than ~40px on desktop the
  // Top 5 card moves into the left column, then both stretch to equal height.
  const leftColRef = useRef(null);
  const rightColRef = useRef(null);
  const [top5InLeft, setTop5InLeft] = useState(false);
  const [balanced, setBalanced] = useState(false);
  const [liveRecords, setLiveRecords] = useState([]);
  const [liveError, setLiveError] = useState('');
  const [liveReady, setLiveReady] = useState(false);

  const today = todayKey();
  const isStudent = user?.role === 'student';
  const canViewAllStudentsPerformance = ['admin', 'principal', 'teacher'].includes(user?.role);
  const studentUid = isStudent ? user?.studentId || user?.uid || '' : '';

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [daySummary, bars, trendData, tb, myMonth, list, instPct, allPerf] = await Promise.all([
        attendanceService.getDaySummary(selected, extraHolidays),
        reportService.getTradeStatsForDate(selected, extraHolidays),
        reportService.getMonthTrend(monthRef, extraHolidays),
        reportService.getTopBottomTrades(monthRef, extraHolidays),
        (async () => {
          if (!isStudent) return null;
          try {
            const me = await studentService.getStudentById(user.studentId || user.uid);
            if (!me) return null;
            return attendanceService.getStudentMonth(me, monthRef, extraHolidays);
          } catch {
            return null;
          }
        })(),
        reportService.getWatchlist(monthRef, extraHolidays, 75, 10),
        reportService.getInstituteMonthPercent(monthRef, extraHolidays),
        // Staff-only aggregate; never fetched for STUDENT callers.
        canViewAllStudentsPerformance
          ? reportService.getAllStudentsPerformance(monthRef, extraHolidays)
          : Promise.resolve(null)
      ]);

      setSummary(daySummary);
      setTradeBars(bars);
      setTrend(trendData);
      setTopBottom(tb);
      setOwnMonth(myMonth);
      setWatchlist(list);
      setMonthPercent(instPct);
      setAllPerformance(allPerf);

      if (isStudent) {
        try {
          const me = await studentService.getStudentById(user.studentId || user.uid);
          if (me) {
            const seven = [];
            for (let i = 6; i >= 0; i--) {
              const d = addDays(today, -i);
              const rec = await attendanceService.getStudentDay(me, d, extraHolidays);
              seven.push({ date: d, status: rec.status });
            }
            setLast7(seven);
          }
        } catch {
          setLast7([]);
        }
      }
    } catch (err) {
      setLoadError(err.message || 'Could not load dashboard data.');
    } finally {
      setLoading(false);
    }
  }, [selected, monthRef, extraHolidays, isStudent, user, today, canViewAllStudentsPerformance]);

  useEffect(() => {
    load();
  }, [load]);

  // Re-measure only when the month (and therefore the Top/Bottom data)
  // changes; day-to-day refreshes keep the stretch so nothing shifts.
  useEffect(() => {
    setBalanced(false);
    setTop5InLeft(false);
  }, [monthRef]);

  useEffect(() => {
    if (isStudent || loading || !summary || balanced) return;
    if (window.innerWidth < 900) return;
    const left = leftColRef.current?.offsetHeight || 0;
    const right = rightColRef.current?.offsetHeight || 0;
    if (!left || !right) return;
    setTop5InLeft(Math.abs(right - left) > 40);
    setBalanced(true);
  }, [isStudent, loading, summary, tradeBars, topBottom.top5, balanced]);

  // Latest load() for the realtime subscription below (which must not become
  // a dependency of the subscribe effect and resubscribe on every reload).
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  // Phase 4: one realtime listener for the signed-in student's own records.
  // New/updated Excel-sync writes appear here without a manual refresh.
  useEffect(() => {
    if (!isStudent || !studentUid) return undefined;
    setLiveReady(false);
    setLiveError('');
    let isFirstSnapshot = true;
    const unsubscribe = attendanceService.subscribeToStudentRecords(
      studentUid,
      (records) => {
        setLiveRecords(
          toStudentAttendanceRows(records, {
            studentUid,
            fallbackName: user?.name || '',
            limit: 10
          })
        );
        setLiveReady(true);
        // The table above updates from this listener directly; refresh the
        // one-shot KPI/month aggregates too so the whole dashboard reflects
        // newly synced records without a manual reload. The initial snapshot
        // is skipped because load() already ran on mount.
        if (isFirstSnapshot) {
          isFirstSnapshot = false;
        } else if (loadRef.current) {
          loadRef.current();
        }
      },
      (err) => {
        setLiveError(err.message || 'Could not load your attendance records.');
        setLiveReady(true);
      },
      user?.uid
    );
    return unsubscribe;
  }, [isStudent, studentUid, user?.name, user?.uid]);

  const pendingRequests = useMemo(
    () => requests.filter((r) => r.status === REQUEST_STATUSES.PENDING),
    [requests]
  );

  const onSelectDay = (day) => {
    setSelected(day);
  };

  const onMonthChange = (key) => {
    setMonthRef(key);
    if (monthKey(key) !== monthKey(selected)) {
      const first = key.slice(0, 8) + '01';
      const candidate = first > today ? today : first;
      const sel = parseKey(key).getDate() >= 1 ? key : candidate;
      setSelected(monthKey(key) === monthKey(today) ? today : sel.slice(0, 8) + '01');
    }
  };

  const decide = async (req, decision) => {
    const remark = decision === REQUEST_STATUSES.REJECTED ? window.prompt('Remark for rejection (optional):') || '' : '';
    try {
      await decideRequest(req.id, decision, remark);
    } catch {
      return;
    }
    pushNotification({
      title: `Your holiday request for ${fmtShort(req.fromDate)} was ${decision.toLowerCase()}`,
      body: remark || req.reason,
      link: '/requests',
      audienceUserId: req.requesterUid,
    });
  };

  if (loading && !summary) return <Loader label="Loading dashboard…" />;

  const donutPresent = summary?.percent ?? 0;
  const selectedIsHoliday = isHoliday(selected);

  const attendanceColumns = [
    {
      key: 'studentName',
      label: 'Student Name',
      sortable: true,
      render: (row) => (
        <span style={{ fontWeight: 600, color: 'var(--navy)' }}>
          {row.studentName || user?.name || '—'}
        </span>
      )
    },
    {
      key: 'date',
      label: 'Date',
      sortable: true,
      render: (row) => fmtDate(row.date)
    },
    { key: 'inLabel', label: 'In Time' },
    { key: 'outLabel', label: 'Out Time' },
    {
      key: 'status',
      label: 'Status',
      render: (row) => <StatusPill status={row.status} />
    }
  ];

  const hbRow = (t) => (
    <div key={t.code} className="hbar-row">
      <span className="hb-label">{t.code}</span>
      <div className="hbar-track">
        <div
          className={`hbar-fill${t.percent < 60 ? ' low' : t.percent < 75 ? ' mid' : ''}`}
          style={{ width: `${t.percent}%` }}
        />
      </div>
      <span className="hb-val">{t.percent}%</span>
    </div>
  );

  const top5Card = (
    <div className="card dash-card dash-order-top5">
      <h3 className="section-title">
        <CheckCircle2 size={16} style={{ verticalAlign: -2, color: '#138454' }} /> Top 5 trades
      </h3>
      <p className="section-sub">By attendance % this month</p>
      {topBottom.top5.length ? (
        topBottom.top5.map(hbRow)
      ) : (
        <p className="dash-empty">No trade data for this month yet.</p>
      )}
    </div>
  );

  const bottom5Card = (
    <div className="card dash-card dash-order-bottom5">
      <h3 className="section-title">
        <AlertTriangle size={16} style={{ verticalAlign: -2, color: '#c33e49' }} /> Bottom 5 trades
      </h3>
      <p className="section-sub">By attendance % this month</p>
      {topBottom.bottom5.length ? (
        topBottom.bottom5.map(hbRow)
      ) : (
        <p className="dash-empty">No trade data for this month yet.</p>
      )}
    </div>
  );

  return (
    <div>
      <div className="page-head">
        <h1>{isStudent ? 'Student Dashboard' : 'Dashboard'}</h1>
        <p>
          {isStudent ? 'Your attendance overview' : 'Institute overview'} · {fmtDate(selected)}
        </p>
      </div>

      {loadError && (
        <div className="error-banner" role="alert">
          {loadError}{' '}
          <button type="button" className="btn btn-sm" onClick={load} style={{ marginLeft: 8 }}>
            Retry
          </button>
        </div>
      )}

      {loading && summary && (
        <div className="refresh-bar" role="progressbar" aria-label="Refreshing dashboard" />
      )}

      {!isStudent && summary && (
        <div className="grid-kpi">
          <StatCard label="Total students" value={summary.total} sub="All trades" />
          <StatCard label="Present today" value={summary.present} accent="#138454" sub={fmtShort(selected)} />
          <StatCard label="Absent today" value={summary.absent} accent="#c33e49" sub={fmtShort(selected)} />
          <StatCard label="Late today" value={summary.late} accent="#c2410c" sub={fmtShort(selected)} />
          <StatCard label="Attendance today" value={`${summary.percent}%`} accent="#2864dc" sub="Present / total" />
        </div>
      )}

      {isStudent && ownMonth && (
        <div className="grid-kpi" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))' }}>
          <StatCard label="Present (month)" value={ownMonth.present} accent="#138454" sub={`${ownMonth.percent}% this month`} />
          <StatCard label="Absent (month)" value={ownMonth.absent} accent="#c33e49" />
          <StatCard label="Late (month)" value={ownMonth.late} accent="#c2410c" />
          <StatCard label="Working days" value={ownMonth.workingDays} sub="This month" />
        </div>
      )}

      {!isStudent && summary && (
        <div className="card hero">
          <Donut percent={donutPresent} centerLabel={`${donutPresent}%`} centerSub="Present" />
          <div style={{ flex: '1 1 280px' }}>
            <h2>Overall attendance · all trades</h2>
            <p>
              {fmtDate(selected)} · {monthPercent != null ? `Month average ${monthPercent}% · ` : ''}
              {tradeBars.length} trades · {summary.total} students
            </p>
            <div className="hero-stats" style={{ marginTop: 16 }}>
              <div className="hero-stat">
                <div className="hs-v">{summary.total}</div>
                <div className="hs-l">Total</div>
              </div>
              <div className="hero-stat">
                <div className="hs-v">{summary.present}</div>
                <div className="hs-l">Present</div>
              </div>
              <div className="hero-stat">
                <div className="hs-v">{summary.absent}</div>
                <div className="hs-l">Absent</div>
              </div>
              <div className="hero-stat">
                <div className="hs-v">{summary.late}</div>
                <div className="hs-l">Late</div>
              </div>
              <div className="hero-stat">
                <div className="hs-v">{tradeBars.length}</div>
                <div className="hs-l">Trades</div>
              </div>
            </div>
          </div>
        </div>
      )}

      {canViewAllStudentsPerformance && allPerformance && (
        <div className="card" style={{ padding: '18px 20px', marginTop: 16 }}>
          <h3 className="section-title">All Students Performance</h3>
          <p className="section-sub">
            Combined attendance for {monthLabel(monthRef)} · Sundays, holidays and 1st/3rd Saturdays excluded
          </p>
          <div className="grid-kpi" style={{ marginTop: 14 }}>
            <StatCard label="Total Students" value={allPerformance.totalStudents} sub="All students" />
            <StatCard label="Total Present" value={allPerformance.totalPresent} accent="#138454" sub="This month" />
            <StatCard label="Total Absent" value={allPerformance.totalAbsent} accent="#c33e49" sub="This month" />
            <StatCard
              label="Overall Attendance Percentage"
              value={`${allPerformance.percent}%`}
              accent="#2864dc"
              sub={`${allPerformance.workingDays} working days`}
            />
          </div>
        </div>
      )}

      {isStudent && ownMonth && (
        <div className="card hero">
          <Donut percent={ownMonth.percent} centerLabel={`${ownMonth.percent}%`} centerSub="This month" />
          <div style={{ minWidth: 220, flex: 1 }}>
            <h2>Your attendance this month</h2>
            <p>
              {ownMonth.present} of {ownMonth.workingDays} working days present ·{' '}
              {fmtDate(selected)}
            </p>
            {last7.length > 0 && (
              <div className="last7" style={{ marginTop: 14 }}>
                {last7.map((d) => (
                  <div key={d.date} className="d7" style={{ background: 'rgba(255,255,255,0.08)', borderColor: 'rgba(255,255,255,0.18)', color: '#fff' }}>
                    <div style={{ fontWeight: 700 }}>{fmtShort(d.date)}</div>
                    <div style={{ marginTop: 4 }}>
                      <StatusPill status={d.status} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {isStudent && (
        <div className="card" style={{ padding: '18px 20px', marginTop: 16 }}>
          <h3 className="section-title">My attendance records</h3>
          <p className="section-sub">Latest synced attendance · updates automatically</p>
          {liveError && (
            <div className="error-banner" role="alert">
              {liveError}
            </div>
          )}
          {!liveReady ? (
            <Loader label="Loading attendance…" />
          ) : (
            <DataTable
              columns={attendanceColumns}
              rows={liveRecords}
              emptyMessage="No attendance records yet."
            />
          )}
        </div>
      )}

      <div className={`grid-2 dash-grid${balanced ? ' stretched' : ''}`}>
        <div className="dash-col" ref={leftColRef}>
        <div className="card dash-card dash-order-cal">
          <Calendar
            monthRef={monthRef}
            selected={selected}
            onSelect={onSelectDay}
            onMonthChange={onMonthChange}
            isHoliday={isHoliday}
            holidayInfo={holidayInfo}
            daySummary={
              summary && !isStudent ? (
                <div className="day-stats">
                  <span className="ds">
                    Present <b>{summary.present}</b>
                  </span>
                  <span className="ds">
                    Absent <b>{summary.absent}</b>
                  </span>
                  <span className="ds">
                    Late <b>{summary.late}</b>
                  </span>
                  <span className="ds">
                    <b>{summary.percent}%</b> present
                  </span>
                  {selectedIsHoliday && <StatusPill status="Holiday" />}
                </div>
              ) : null
            }
          />
        </div>

        <div className="card dash-card dash-order-donut grow">
          <h3 className="section-title">Present vs Absent vs Late</h3>
          <p className="section-sub">{fmtDate(selected)}</p>
          {summary && <StudentChart present={summary.present} absent={summary.absent} late={summary.late} />}
          {summary && (
            <div style={{ marginTop: 8 }}>
              <DonutLegend
                items={[
                  { label: 'Present', value: summary.present, color: '#169b62' },
                  { label: 'Absent', value: summary.absent, color: '#d94b55' },
                  { label: 'Late', value: summary.late, color: '#e8912d' }
                ]}
              />
            </div>
          )}
        </div>

        {top5InLeft && top5Card}
        </div>

        <div className="dash-col" ref={rightColRef}>
          <div className="card dash-card dash-order-trades">
            <h3 className="section-title">Attendance % per trade</h3>
            <p className="section-sub">For {fmtDate(selected)} · click a bar to open the trade</p>
            {selectedIsHoliday ? (
              <p className="dash-empty">No data for this day — holiday.</p>
            ) : tradeBars.length === 0 ? (
              <p className="dash-empty">No trades found yet.</p>
            ) : (
              <div className="chart-fill">
                <AttendanceChart data={tradeBars} type="bars" fill />
              </div>
            )}
          </div>

          <div className="card dash-card dash-order-trend grow">
            <h3 className="section-title">Daily attendance trend</h3>
            <p className="section-sub">Selected month · Sundays and holidays shown as gaps</p>
            {trend.length === 0 || trend.every((d) => d.percent == null) ? (
              <p className="dash-empty">No attendance recorded this month yet.</p>
            ) : (
              <div className="chart-fill">
                <AttendanceChart data={trend} type="line" fill />
              </div>
            )}
          </div>

        </div>
      </div>

      {!isStudent && (
        <>
          {top5InLeft ? (
            <div style={{ marginTop: 16 }}>{bottom5Card}</div>
          ) : (
            <div className="top5-grid" style={{ marginTop: 16 }}>
              {top5Card}
              {bottom5Card}
            </div>
          )}

          <div className="card" style={{ padding: '18px 20px', marginTop: 16 }}>
            <h3 className="section-title">Low attendance watchlist</h3>
            <p className="section-sub">Students below 75% this month · click a row to open the student</p>
            {watchlist.length === 0 ? (
              <p style={{ color: 'var(--muted)' }}>No students below 75% this month.</p>
            ) : (
              watchlist.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="watchlist-row"
                  onClick={() => navigate(`/students/${s.id}`)}
                >
                  <span>
                    <strong style={{ color: 'var(--navy)' }}>{s.name}</strong>{' '}
                    <span style={{ color: 'var(--muted)' }}>
                      · {s.roll} · {s.tradeCode}
                    </span>
                  </span>
                  <span>
                    <strong style={{ color: s.percent < 60 ? '#c33e49' : '#c2410c' }}>{s.percent}%</strong>
                  </span>
                </button>
              ))
            )}
          </div>

          {user.role === 'principal' && pendingRequests.length > 0 && (
            <div className="card" style={{ padding: '18px 20px', marginTop: 16 }}>
              <h3 className="section-title">
                <ClipboardList size={16} style={{ verticalAlign: -2 }} /> Pending holiday requests ({pendingCount})
              </h3>
              <p className="section-sub">Awaiting the Principal&apos;s decision</p>
              {pendingRequests.slice(0, 5).map((r) => (
                <div key={r.id} className="watchlist-row" style={{ cursor: 'default' }}>
                  <span>
                    <strong style={{ color: 'var(--navy)' }}>{r.requesterName}</strong>{' '}
                    <span style={{ color: 'var(--muted)' }}>
                      · {fmtShort(r.fromDate)}
                      {r.toDate !== r.fromDate ? ` → ${fmtShort(r.toDate)}` : ''} · {r.reason}
                    </span>
                  </span>
                  <span style={{ display: 'flex', gap: 6 }}>
                    <Button size="sm" onClick={() => navigate('/requests')}>
                      Review
                    </Button>
                    <Button size="sm" variant="primary" onClick={() => decide(r, REQUEST_STATUSES.APPROVED)}>
                      Approve
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => decide(r, REQUEST_STATUSES.REJECTED)}>
                      Reject
                    </Button>
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="card" style={{ padding: '18px 20px', marginTop: 16 }}>
            <h3 className="section-title">
              <GraduationCap size={16} style={{ verticalAlign: -2 }} /> Quick links
            </h3>
            <p className="section-sub">
              <CalendarDays size={14} style={{ verticalAlign: -2 }} /> Use the calendar above to explore any day this
              month. Click a trade bar to open that trade.
            </p>
          </div>
        </>
      )}
    </div>
  );
};
