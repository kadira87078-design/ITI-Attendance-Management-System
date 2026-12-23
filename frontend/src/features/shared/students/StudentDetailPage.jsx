import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Copy, Check } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { useHolidays } from '../../../contexts/HolidayContext';
import { attendanceService } from '../../../services/attendanceService';
import { studentService } from '../../../services/studentService';
import { tradeService } from '../../../services/tradeService';
import { Avatar } from '../../../components/common/Avatar';
import { Donut, DonutLegend } from '../../../components/common/Donut';
import { Calendar } from '../../../components/common/Calendar';
import { StatusPill } from '../../../components/common/StatusPill';
import { Loader } from '../../../components/common/Loader';
import { DataTable } from '../../../components/common/DataTable';
import { fmtDate, todayKey } from '../../../utils/dateUtils';
import { Input } from '../../../components/common/Input';

export const StudentDetailPage = () => {
  const { id } = useParams();
  const { user } = useAuth();
  const { allHolidays: extraHolidays, isHoliday, holidayTitle, holidayInfo } = useHolidays();
  const navigate = useNavigate();

  const [student, setStudent] = useState(null);
  const [trade, setTrade] = useState(null);
  const [monthRef, setMonthRef] = useState(todayKey());
  const [selected, setSelected] = useState(todayKey());
  const [monthData, setMonthData] = useState(null);
  const [dayRecord, setDayRecord] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notFound, setNotFound] = useState(false);
  const [emailCopied, setEmailCopied] = useState(false);
  const [editingEmail, setEditingEmail] = useState(false);
  const [emailDraft, setEmailDraft] = useState('');
  const [emailError, setEmailError] = useState('');
  const [emailSaving, setEmailSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const s = await studentService.getStudentById(id);
      if (!s) {
        setNotFound(true);
        setStudent(null);
        return;
      }
      // Students may only view their own record.
      if (user?.role === 'student' && user.studentId && s.id !== user.studentId) {
        setNotFound(true);
        return;
      }
      // Teachers may only view students of their assigned trade.
      // Phase 7/B2: case-insensitive trade comparison (legacy docs may
      // store caller-case tradeId; trade codes are canonical upper-case).
      const myTradeCodes = (user?.trades || []).map((c) => String(c).trim().toUpperCase());
      if (user?.role === 'teacher' && !myTradeCodes.includes(String(s.tradeId || '').trim().toUpperCase())) {
        setNotFound(true);
        return;
      }
      setStudent(s);

      const tradeList = await tradeService.getTrades();
      setTrade(tradeList.find((item) => String(item.code).trim().toUpperCase() === String(s.tradeId || '').trim().toUpperCase()) || null);

      const [month, day] = await Promise.all([
        attendanceService.getStudentMonth(s, monthRef, extraHolidays),
        attendanceService.getStudentDay(s, selected, extraHolidays)
      ]);
      setMonthData(month);
      setDayRecord(day);
    } catch (err) {
      if (err.code === 'permission-denied' || err.code === 'not-found') {
        setNotFound(true);
      } else {
        setLoadError(err.message || 'Could not load this student.');
      }
    } finally {
      setLoading(false);
    }
  }, [id, monthRef, selected, extraHolidays, user]);

  useEffect(() => {
    load();
  }, [load]);

  const dayClass = useCallback(
    (day) => {
      const rec = monthData?.days.find((d) => d.date === day);
      if (!rec || rec.status === 'Holiday' || rec.status === 'No record') return '';
      if (rec.status === 'Present') return 'present';
      if (rec.status === 'Absent') return 'absent';
      return 'leave';
    },
    [monthData]
  );

  // Holiday display follows the viewed student's trade, not the viewer's:
  // an Admin/Principal/Teacher must see a TRADE holiday only for students
  // of that trade.
  const studentTradeId = student?.tradeId || '';
  const studentIsHoliday = useCallback(
    (day) => isHoliday(day, studentTradeId),
    [isHoliday, studentTradeId]
  );
  const studentHolidayInfo = useCallback(
    (day) => holidayInfo(day, studentTradeId),
    [holidayInfo, studentTradeId]
  );
  const studentHolidayTitle = useCallback(
    (day) => holidayTitle(day, studentTradeId),
    [holidayTitle, studentTradeId]
  );

  if (loading && !student && !notFound) return <Loader label="Loading student…" />;

  if (notFound) {
    return (
      <div className="card" style={{ padding: 32, textAlign: 'center' }}>
        <h2 style={{ color: 'var(--navy)' }}>Student not found</h2>
        <p style={{ color: 'var(--muted)' }}>This record does not exist or you do not have access to it.</p>
        <Link className="btn btn-primary" to="/students">
          Back to Students
        </Link>
      </div>
    );
  }

  if (!student) {
    return (
      <div className="card" style={{ padding: 28 }}>
        {loadError || 'Student not found.'}
      </div>
    );
  }

  const percent = monthData?.percent ?? 0;

  const dayTimes = dayRecord ? (
    <div className="kv-grid" style={{ marginTop: 4 }}>
      <div className="kv">
        <div className="k">In Time</div>
        <div className="v">{dayRecord.inLabel || '—'}</div>
      </div>
      <div className="kv">
        <div className="k">Out Time</div>
        <div className="v">{dayRecord.outLabel || '—'}</div>
      </div>
    </div>
  ) : null;

  const monthColumns = [
    {
      key: 'studentName',
      label: 'Student Name',
      sortable: true,
      render: (row) => (
        <span style={{ fontWeight: 600, color: 'var(--navy)' }}>{row.studentName || '—'}</span>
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

  const monthRows = (monthData?.days || [])
    .filter((d) => d.recorded)
    .map((d) => ({
      id: d.date,
      studentName: student.name,
      date: d.date,
      inLabel: d.inLabel || '—',
      outLabel: d.outLabel || '—',
      status: d.status
    }));

  const isAdminUser = user?.role === 'admin';

  const startEditEmail = () => {
    setEmailDraft(student?.email || '');
    setEmailError('');
    setEditingEmail(true);
  };

  const saveEmail = async () => {
    const nextEmail = emailDraft.trim();
    setEmailError('');
    if (!nextEmail) return setEmailError('Email is required.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) {
      return setEmailError('Enter a valid email address.');
    }
    if (nextEmail.toLowerCase() === String(student?.email || '').trim().toLowerCase()) {
      setEditingEmail(false);
      return;
    }
    setEmailSaving(true);
    try {
      // ADMIN-only backend operation (updateStudent requires ADMIN and
      // synchronizes Firebase Auth + Firestore with rollback on failure).
      await studentService.updateStudent(student.uid || student.id, { email: nextEmail });
      setEditingEmail(false);
      await load();
    } catch (err) {
      setEmailError(err.message || 'Could not update the email address.');
    } finally {
      setEmailSaving(false);
    }
  };

  const copyEmail = async () => {
    if (!student?.email) return;
    try {
      await navigator.clipboard.writeText(student.email);
      setEmailCopied(true);
      setTimeout(() => setEmailCopied(false), 2000);
    } catch {
      setEmailCopied(false);
    }
  };

  return (
    <div>
      <button type="button" className="btn btn-sm" onClick={() => navigate(-1)} style={{ marginBottom: 14 }}>
        <ArrowLeft size={14} /> Back
      </button>

      <div className="page-head" style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
          <Avatar name={student.name} size="lg" />
          <div>
            <h1 style={{ margin: 0 }}>{student.name}</h1>
            <p style={{ margin: '2px 0 0', color: 'var(--muted)' }}>
              {student.rollNumber} · {student.tradeId}
              {trade ? ` — ${trade.name}` : ''}
            </p>
          </div>
        </div>
      </div>

      {loadError && <div className="error-banner" role="alert">{loadError}</div>}

      <div className="card" style={{ padding: '20px 22px', marginBottom: 16 }}>
        <div className="kv-grid">
          <div className="kv">
            <div className="k">Email</div>
            <div className="v">
              {editingEmail ? (
                <span style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 260 }}>
                  <Input
                    label="New email (ADMIN only)"
                    name="studentDetailEmail"
                    value={emailDraft}
                    onChange={(e) => setEmailDraft(e.target.value)}
                    placeholder="Student email address"
                  />
                  {emailError && <div className="error-banner" role="alert">{emailError}</div>}
                  <span style={{ display: 'flex', gap: 8 }}>
                    <button type="button" className="btn btn-sm btn-primary" onClick={saveEmail} disabled={emailSaving}>
                      {emailSaving ? 'Saving…' : 'Save email'}
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => { setEditingEmail(false); setEmailError(''); }} disabled={emailSaving}>
                      Cancel
                    </button>
                  </span>
                </span>
              ) : (
                <>
                  {student.email || 'Not assigned'}
                  {student.email && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={copyEmail}
                      aria-label="Copy email"
                      style={{ marginLeft: 8 }}
                    >
                      {emailCopied ? <Check size={13} /> : <Copy size={13} />}
                      {emailCopied ? 'Copied' : 'Copy'}
                    </button>
                  )}
                  {isAdminUser && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={startEditEmail}
                      aria-label="Edit email"
                      style={{ marginLeft: 8 }}
                    >
                      Edit Email
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
          <div className="kv">
            <div className="k">Roll number</div>
            <div className="v">{student.rollNumber || '—'}</div>
          </div>
          <div className="kv">
            <div className="k">Trade</div>
            <div className="v">{trade ? `${student.tradeId} — ${trade.name}` : student.tradeId || '—'}</div>
          </div>
          {user?.role !== 'teacher' && (
            <div className="kv">
              <div className="k">LOGIN ID</div>
              <div className="v">{student.loginId || 'Not assigned'}</div>
            </div>
          )}
          {student.phone && (
            <div className="kv">
              <div className="k">Phone</div>
              <div className="v">{student.phone}</div>
            </div>
          )}
          {student.dateOfBirth && (
            <div className="kv">
              <div className="k">Date of birth</div>
              <div className="v">{student.dateOfBirth}</div>
            </div>
          )}
          {student.admissionDate && (
            <div className="kv">
              <div className="k">Admission date</div>
              <div className="v">{student.admissionDate}</div>
            </div>
          )}
          {student.address && (
            <div className="kv">
              <div className="k">Address</div>
              <div className="v">{student.address}</div>
            </div>
          )}
          {student.parentGuardianName && (
            <div className="kv">
              <div className="k">Parent/Guardian name</div>
              <div className="v">{student.parentGuardianName}</div>
            </div>
          )}
          {student.parentGuardianPhone && (
            <div className="kv">
              <div className="k">Parent/Guardian phone</div>
              <div className="v">{student.parentGuardianPhone}</div>
            </div>
          )}
          <div className="kv">
            <div className="k">Status</div>
            <div className="v"><StatusPill status={student.status || 'Active'} /></div>
          </div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card" style={{ padding: '20px 22px' }}>
          <h3 className="section-title">This month</h3>
          <p className="section-sub">
            {monthData?.present ?? 0} of {monthData?.workingDays ?? 0} working days present
            {monthData?.recordedDays === 0 ? ' · no records yet' : ''}
          </p>
          <div style={{ display: 'flex', gap: 22, alignItems: 'center', flexWrap: 'wrap' }}>
            <Donut percent={percent} color="#2864dc" track="#edf1f6" darkTrack="#edf1f6" centerLabel={`${percent}%`} centerSub="Present" />
            <DonutLegend
              items={[
                { label: 'Present', value: monthData?.present ?? 0, color: '#169b62' },
                { label: 'Absent', value: monthData?.absent ?? 0, color: '#d94b55' },
                { label: 'Late', value: monthData?.late ?? 0, color: '#e8912d' }
              ]}
            />
          </div>
          <div style={{ marginTop: 16 }}>
            <Calendar
              monthRef={monthRef}
              selected={selected}
              onSelect={(d) => setSelected(d)}
              onMonthChange={setMonthRef}
              getDayClass={dayClass}
              isHoliday={studentIsHoliday}
              holidayInfo={studentHolidayInfo}
            />
          </div>
        </div>

        <div className="card" style={{ padding: '22px 24px', alignSelf: 'start' }}>
          <h3 className="section-title">Day detail</h3>
          <p className="section-sub">{fmtDate(selected)}</p>
          {loading ? (
            <Loader label="Loading day…" />
          ) : dayRecord ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <span style={{ color: 'var(--muted)', fontSize: 12.5 }}>Status</span>
                <div style={{ marginTop: 4 }}>
                  <StatusPill status={studentIsHoliday(selected) ? 'Holiday' : dayRecord.status} />
                </div>
              </div>
              {studentIsHoliday(selected) ? (
                <p style={{ color: 'var(--muted)', margin: 0 }}>
                  {studentHolidayTitle(selected) || 'Holiday'} — no entry.
                </p>
              ) : dayRecord.status === 'Absent' ? (
                <p style={{ color: 'var(--muted)', margin: 0 }}>Marked absent for this day.</p>
              ) : dayRecord.status === 'Late' ? (
                <>
                  <p style={{ color: 'var(--muted)', margin: 0 }}>Marked late by the attendance device or staff.</p>
                  {dayTimes}
                </>
              ) : dayRecord.status === 'Present' ? (
                <>
                  <p style={{ color: 'var(--muted)', margin: 0 }}>Present.</p>
                  {dayTimes}
                </>
              ) : (
                <p style={{ color: 'var(--muted)', margin: 0 }}>No attendance record for this date.</p>
              )}
              <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: 0 }}>
                Tip: select any day on the calendar to see that day&apos;s record.
              </p>
            </div>
          ) : (
            <p style={{ color: 'var(--muted)' }}>No record for this date.</p>
          )}
        </div>
      </div>

      <div className="card" style={{ padding: '20px 22px', marginTop: 16 }}>
        <h3 className="section-title">Attendance this month</h3>
        <p className="section-sub">Recorded days with in/out times</p>
        <DataTable
          columns={monthColumns}
          rows={monthRows}
          emptyMessage="No attendance records this month."
        />
      </div>
    </div>
  );
};

export const useToday = () => todayKey();
