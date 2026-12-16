import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, X } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { useRequests } from '../../../contexts/RequestContext';
import { useNotifications } from '../../../contexts/NotificationContext';
import { Button } from '../../../components/common/Button';
import { Input, Select, Textarea } from '../../../components/common/Input';
import { Modal } from '../../../components/common/Modal';
import { StatusPill } from '../../../components/common/StatusPill';
import { DataTable } from '../../../components/common/DataTable';
import { EmptyState } from '../../../components/common/Loader';
import { REQUEST_STATUSES } from '../../../constants/statuses';
import { fmtDate, fmtShort, todayKey } from '../../../utils/dateUtils';
import { studentService } from '../../../services/studentService';
import { teacherService } from '../../../services/teacherService';
import { tradeService } from '../../../services/tradeService';
import { batchService } from '../../../services/batchService';
import { BACKEND_API_URL } from '../../../firebase/config';

export const RequestsPage = () => {
  const { user, can } = useAuth();
  const { requests, createRequest, decideRequest } = useRequests();
  const { push: pushNotification } = useNotifications();

  const today = todayKey();
  const isTeacher = user?.role === 'teacher';
  const isStudent = user?.role === 'student';
  const isPrincipal = user?.role === 'principal';
  const isAdmin = user?.role === 'admin';
  // Holiday requests: TEACHER/STUDENT submit, PRINCIPAL decides, ADMIN none.
  // (The student-addition section below is a separate pre-existing workflow
  // and keeps its current ADMIN-approval behaviour unchanged.)
  const showHolidays = !isAdmin;

  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState(today);
  const [reason, setReason] = useState('');
  const [tradeCode, setTradeCode] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [filterStatus, setFilterStatus] = useState('');
  const [filterTeacher, setFilterTeacher] = useState('');
  const [sarList, setSarList] = useState([]);
  const [sarError, setSarError] = useState('');
  const [sarSuccess, setSarSuccess] = useState('');
  const [sarBusy, setSarBusy] = useState(false);
  const [sarTrades, setSarTrades] = useState([]);
  const [sarBatches, setSarBatches] = useState([]);
  const [sarTeachers, setSarTeachers] = useState([]);
  const [sarForm, setSarForm] = useState({
    studentName: '',
    studentRollNumber: '',
    tradeId: '',
    batchId: '',
    username: '',
    teacherUid: ''
  });

  const loadStudentRequests = useCallback(async () => {
    if (!BACKEND_API_URL) return;
    try {
      const list = await studentService.listStudentAdditionRequests();
      setSarList(list);
    } catch (err) {
      setSarError(err.message || 'Could not load student addition requests.');
    }
  }, []);

  useEffect(() => {
    if (!BACKEND_API_URL) return;
    // STUDENTs use this page only for their own holiday requests: never
    // load the student-addition workflow (backend denies STUDENTs anyway)
    // or batches (backend denies STUDENTs); trades still feed the
    // optional holiday-request trade select.
    if (!isStudent) loadStudentRequests();
    (async () => {
      try {
        const tradeList = await tradeService.getTrades();
        setSarTrades(tradeList);
        if (!isStudent) {
          const batchList = await batchService.getBatches();
          setSarBatches(batchList);
        }
        if (isAdmin) {
          const teacherList = await teacherService.getTeachers();
          setSarTeachers(teacherList);
        }
      } catch {
        // Selects stay empty; submission validation will surface the issue.
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [BACKEND_API_URL]);

  const submitStudentRequest = async (e) => {
    e.preventDefault();
    setSarError('');
    setSarSuccess('');
    if (!sarForm.studentName.trim()) return setSarError('Student name is required.');
    if (!sarForm.studentRollNumber.trim()) return setSarError('Roll number is required.');
    if (!sarForm.tradeId) return setSarError('Select a trade.');
    if (!sarForm.batchId) return setSarError('Select a batch.');
    if (isAdmin && !sarForm.teacherUid) return setSarError('Select the teacher submitting this request.');
    setSarBusy(true);
    try {
      const result = await studentService.submitStudentAdditionRequest(sarForm);
      setSarSuccess(`Student addition request submitted (${result.requestId}). Awaiting Administrator approval.`);
      setSarForm({ studentName: '', studentRollNumber: '', tradeId: '', batchId: '', username: '', teacherUid: '' });
      await loadStudentRequests();
    } catch (err) {
      setSarError(err.message || 'Could not submit the student addition request.');
    } finally {
      setSarBusy(false);
    }
  };

  const decideStudentRequest = async (requestId, decision) => {
    setSarError('');
    setSarSuccess('');
    setSarBusy(true);
    try {
      if (decision === 'APPROVED') {
        const result = await studentService.approveStudentAdditionRequest(requestId);
        setSarSuccess(`Student approved. Login email: ${result.email}.`);
      } else {
        await studentService.rejectStudentAdditionRequest(requestId, '');
        setSarSuccess('Student addition request rejected.');
      }
      await loadStudentRequests();
    } catch (err) {
      setSarError(err.message || 'Could not update the student addition request.');
    } finally {
      setSarBusy(false);
    }
  };

  const [deciding, setDeciding] = useState(null);
  const [decision, setDecision] = useState(REQUEST_STATUSES.APPROVED);
  const [remark, setRemark] = useState('');

  const visible = useMemo(() => {
    let list = [...requests];
    if (isTeacher || isStudent) {
      list = list.filter((r) => r.requesterUid === user?.uid || r.requesterUid === user?.id);
    }
    if (filterStatus) list = list.filter((r) => r.status === filterStatus);
    if (filterTeacher && isPrincipal) {
      list = list.filter((r) =>
        String(r.requesterName || '').toLowerCase().includes(filterTeacher.toLowerCase()),
      );
    }
    return list.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  }, [requests, isTeacher, isStudent, isPrincipal, user, filterStatus, filterTeacher]);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    if (!fromDate || !toDate) {
      setError('Please select from and to dates.');
      return;
    }
    if (toDate < fromDate) {
      setError('To date cannot be before From date.');
      return;
    }
    if (fromDate < today) {
      setError('Requests must be for today or a future date.');
      return;
    }
    if (!reason.trim()) {
      setError('Reason is required.');
      return;
    }
    try {
      const req = await createRequest({
        fromDate,
        toDate,
        reason: reason.trim(),
        tradeId: tradeCode || undefined,
      });
      pushNotification({
        title: `New holiday request from ${user.name} for ${fmtShort(fromDate)}`,
        body: reason.trim(),
        link: '/requests',
        audienceRole: 'principal',
      });
      setSuccess(`Request submitted for ${fmtDate(req.fromDate)}.`);
      setReason('');
      setTradeCode('');
    } catch (err) {
      setError(err.message || 'Could not submit the holiday request.');
    }
  };

  const openDecide = (req, dec) => {
    setDeciding(req);
    setDecision(dec);
    setRemark('');
  };

  const confirmDecide = async () => {
    if (!deciding) return;
    try {
      await decideRequest(deciding.id, decision, remark.trim());
    } catch (err) {
      setError(err.message || 'Could not record the decision.');
      setDeciding(null);
      return;
    }
    pushNotification({
      title: `Your holiday request for ${fmtShort(deciding.fromDate)} was ${decision.toLowerCase()}`,
      body: remark.trim() || deciding.reason,
      link: '/requests',
      audienceUserId: deciding.requesterUid,
    });
    setDeciding(null);
  };

  const columns = [
    {
      key: 'requesterName',
      label: 'Requested by',
      sortable: true,
      render: (r) => <span style={{ fontWeight: 600, color: 'var(--navy)' }}>{r.requesterName}</span>
    },
    {
      key: 'range',
      label: 'Dates',
      render: (r) => (
        <span>
          {fmtShort(r.fromDate)}
          {r.toDate !== r.fromDate ? ` → ${fmtShort(r.toDate)}` : ''}
        </span>
      )
    },
    { key: 'reason', label: 'Reason' },
    {
      key: 'trade',
      label: 'Trade',
      render: (r) => r.tradeId || '—'
    },
    {
      key: 'status',
      label: 'Status',
      sortable: true,
      render: (r) => <StatusPill status={r.status} />
    },
    {
      key: 'remark',
      label: 'Remark',
      render: (r) => <span style={{ color: 'var(--muted)' }}>{r.decisionRemark || '—'}</span>
    },
    ...(isPrincipal
      ? [
          {
            key: 'actions',
            label: 'Actions',
            render: (r) =>
              r.status === REQUEST_STATUSES.PENDING ? (
                <span className="row-actions">
                  <Button size="sm" variant="primary" onClick={() => openDecide(r, REQUEST_STATUSES.APPROVED)}>
                    <Check size={13} /> Approve
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => openDecide(r, REQUEST_STATUSES.REJECTED)}>
                    <X size={13} /> Reject
                  </Button>
                </span>
              ) : (
                <span style={{ color: 'var(--muted)', fontSize: 12.5 }}>
                  by {r.decidedBy || '—'}
                </span>
              )
          }
        ]
      : [])
  ];

  return (
    <div>
      <div className="page-head">
        <h1>{isAdmin ? 'Student Addition Requests' : 'Holiday Requests'}</h1>
        <p>
          {(isTeacher || isStudent) && 'Apply for a holiday and track your requests'}
          {isPrincipal && 'Review and decide holiday requests'}
          {isAdmin && 'Student addition requests are managed below; holiday requests are decided by the Principal.'}
        </p>
      </div>

      {(isTeacher || isStudent) && can('request.create') && (
        <div className="card" style={{ padding: '20px 22px', marginBottom: 16 }}>
          <h3 className="section-title">Apply for holiday</h3>
          <p className="section-sub">The Principal will review your request.</p>
          {error && (
            <div className="error-banner" role="alert">
              {error}
            </div>
          )}
          {success && (
            <div className="error-banner" style={{ background: '#e6f7ef', borderColor: '#bfe6d2', color: '#138454' }} role="status">
              {success}
            </div>
          )}
          <form onSubmit={submit}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
              <Input label="From date" name="fromDate" type="date" min={today} value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
              <Input label="To date" name="toDate" type="date" min={fromDate || today} value={toDate} onChange={(e) => setToDate(e.target.value)} />
              <Select label="Trade (optional)" name="tradeCode" value={tradeCode} onChange={(e) => setTradeCode(e.target.value)}>
                <option value="">Institute-wide</option>
                {sarTrades.map((t) => (
                  <option key={t.code} value={t.code}>
                    {t.code} — {t.name}
                  </option>
                ))}
              </Select>
            </div>
            <div style={{ marginTop: 12 }}>
              <Textarea label="Reason *" name="reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Family function at home town" />
            </div>
            <Button type="submit" variant="primary" style={{ marginTop: 14 }}>
              Submit request
            </Button>
          </form>
        </div>
      )}

      {!isStudent && (
      <div className="card" style={{ padding: '20px 22px', marginBottom: 16 }}>
        <h3 className="section-title">Student addition requests</h3>
        <p className="section-sub">
          Teachers submit a proposed student; submitting never creates an account. Only a
          Principal approval provisions the student login.
        </p>
        {!BACKEND_API_URL ? (
          <p style={{ color: 'var(--muted)' }}>
            Student requests are handled by the trusted backend service, which is not configured
            in this environment.
          </p>
        ) : (
          <>
            {sarError && (
              <div className="error-banner" role="alert" style={{ marginTop: 12 }}>
                {sarError}
              </div>
            )}
            {sarSuccess && (
              <div
                className="error-banner"
                role="status"
                style={{ marginTop: 12, background: '#e6f7ef', borderColor: '#bfe6d2', color: '#138454' }}
              >
                {sarSuccess}
              </div>
            )}
            {(isTeacher || isAdmin) && (
              <form onSubmit={submitStudentRequest} style={{ marginTop: 12 }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
                  <Input
                    label="Student name *"
                    name="sarName"
                    value={sarForm.studentName}
                    onChange={(e) => setSarForm({ ...sarForm, studentName: e.target.value })}
                    placeholder="Full name"
                  />
                  <Input
                    label="Roll number *"
                    name="sarRoll"
                    value={sarForm.studentRollNumber}
                    onChange={(e) =>
                      setSarForm({ ...sarForm, studentRollNumber: e.target.value.toUpperCase() })
                    }
                    placeholder="e.g. S9601"
                  />
                  <Input
                    label="Username (optional)"
                    name="sarUsername"
                    value={sarForm.username}
                    onChange={(e) => setSarForm({ ...sarForm, username: e.target.value.toLowerCase() })}
                    placeholder="Derived from roll if blank"
                  />
                  <Select
                    label="Trade *"
                    name="sarTrade"
                    value={sarForm.tradeId}
                    onChange={(e) => setSarForm({ ...sarForm, tradeId: e.target.value, batchId: '' })}
                  >
                    <option value="">Select trade</option>
                    {sarTrades.map((t) => (
                      <option key={t.code} value={t.code}>
                        {t.code} — {t.name}
                      </option>
                    ))}
                  </Select>
                  <Select
                    label="Batch *"
                    name="sarBatch"
                    value={sarForm.batchId}
                    onChange={(e) => setSarForm({ ...sarForm, batchId: e.target.value })}
                  >
                    <option value="">Select batch</option>
                    {sarBatches
                      .filter((b) => !sarForm.tradeId || !b.tradeId || b.tradeId === sarForm.tradeId)
                      .map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                  </Select>
                  {isAdmin && (
                    <Select
                      label="Submitting teacher *"
                      name="sarTeacher"
                      value={sarForm.teacherUid}
                      onChange={(e) => setSarForm({ ...sarForm, teacherUid: e.target.value })}
                    >
                      <option value="">Select teacher</option>
                      {sarTeachers.map((t) => (
                        <option key={t.uid} value={t.uid}>
                          {t.name} ({t.email})
                        </option>
                      ))}
                    </Select>
                  )}
                </div>
                <Button type="submit" variant="primary" style={{ marginTop: 14 }} disabled={sarBusy}>
                  {sarBusy ? 'Submitting…' : 'Submit student request'}
                </Button>
              </form>
            )}
            <div style={{ marginTop: 16 }}>
              {sarList.length === 0 ? (
                <EmptyState message="No student addition requests yet." />
              ) : (
                <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      <th style={{ textAlign: 'left', padding: '4px 6px' }}>Student</th>
                      <th style={{ textAlign: 'left', padding: '4px 6px' }}>Roll</th>
                      <th style={{ textAlign: 'left', padding: '4px 6px' }}>Trade / Batch</th>
                      <th style={{ textAlign: 'left', padding: '4px 6px' }}>Status</th>
                      {isAdmin && <th style={{ textAlign: 'left', padding: '4px 6px' }}>Action</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {sarList.map((r) => (
                      <tr key={r.requestId}>
                        <td style={{ padding: '4px 6px' }}>
                          {r.studentName}
                          {r.username ? ` (@${r.username})` : ''}
                        </td>
                        <td style={{ padding: '4px 6px' }}>{r.studentRollNumber}</td>
                        <td style={{ padding: '4px 6px' }}>
                          {r.tradeId} / {r.batchId}
                        </td>
                        <td style={{ padding: '4px 6px' }}>
                          <StatusPill status={r.status === 'PENDING' ? 'Pending' : r.status === 'APPROVED' ? 'Active' : 'Inactive'} />
                        </td>
                        {isAdmin && (
                          <td style={{ padding: '4px 6px' }}>
                            {r.status === 'PENDING' ? (
                              <span className="row-actions">
                                <Button size="sm" variant="primary" disabled={sarBusy} onClick={() => decideStudentRequest(r.requestId, 'APPROVED')}>
                                  <Check size={13} /> Approve
                                </Button>
                                <Button size="sm" variant="danger" disabled={sarBusy} onClick={() => decideStudentRequest(r.requestId, 'REJECTED')}>
                                  <X size={13} /> Reject
                                </Button>
                              </span>
                            ) : (
                              <span style={{ color: 'var(--muted)', fontSize: 12.5 }}>
                                by {r.decidedBy || '—'}
                              </span>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </>
        )}
      </div>
      )}

      {showHolidays && (
        <>
      <div className="filters">
        <div className="f-item">
          <label htmlFor="req-status">Status</label>
          <select id="req-status" className="input" value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)}>
            <option value="">All statuses</option>
            <option>Pending</option>
            <option>Approved</option>
            <option>Rejected</option>
          </select>
        </div>
        {isPrincipal && (
          <div className="f-item">
            <label htmlFor="req-teacher">Requester name</label>
            <input
              id="req-teacher"
              className="input"
              placeholder="Filter by requester…"
              value={filterTeacher}
              onChange={(e) => setFilterTeacher(e.target.value)}
            />
          </div>
        )}
      </div>

      <div className="card">
        {visible.length === 0 ? (
          <EmptyState message={(isTeacher || isStudent) ? 'You have no holiday requests yet.' : 'No matching requests found.'} />
        ) : (
          <DataTable columns={columns} rows={visible} />
        )}
        {isPrincipal && (
          <p style={{ padding: '12px 16px', color: 'var(--muted)', fontSize: 12.5, margin: 0, borderTop: '1px solid var(--line)' }}>
            Only the Principal can approve or reject holiday requests.
          </p>
        )}
      </div>
        </>
      )}

      <Modal
        open={!!deciding}
        onClose={() => setDeciding(null)}
        title={decision === REQUEST_STATUSES.APPROVED ? 'Approve request' : 'Reject request'}
        footer={
          <>
            <Button onClick={() => setDeciding(null)}>Cancel</Button>
            <Button variant={decision === REQUEST_STATUSES.APPROVED ? 'primary' : 'danger'} onClick={confirmDecide}>
              {decision === REQUEST_STATUSES.APPROVED ? 'Approve' : 'Reject'}
            </Button>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          {decision} <strong>{deciding?.requesterName}</strong>&apos;s request for{' '}
          <strong>
            {deciding && fmtDate(deciding.fromDate)}
            {deciding && deciding.toDate !== deciding.fromDate ? ` → ${fmtDate(deciding.toDate)}` : ''}
          </strong>
          ?
        </p>
        <Textarea
          label={decision === REQUEST_STATUSES.REJECTED ? 'Remark (required for rejection)' : 'Remark (optional)'}
          name="remark"
          value={remark}
          onChange={(e) => setRemark(e.target.value)}
          placeholder="Optional note for the requester"
        />
      </Modal>
    </div>
  );
};
