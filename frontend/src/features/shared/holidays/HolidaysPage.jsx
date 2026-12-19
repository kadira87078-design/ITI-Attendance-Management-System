import { useMemo, useState } from 'react';
import { CalendarPlus, Trash2 } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { useHolidays } from '../../../contexts/HolidayContext';
import { useNotifications } from '../../../contexts/NotificationContext';
import { Button } from '../../../components/common/Button';
import { Input } from '../../../components/common/Input';
import { Modal } from '../../../components/common/Modal';
import { fmtDate, todayKey, addDays, isFixedHoliday } from '../../../utils/dateUtils';

export const HolidaysPage = () => {
  const { can } = useAuth();
  const { extraHolidays, bankHolidays, addHoliday, removeHoliday, clearAll } = useHolidays();
  const { push: pushNotification } = useNotifications();

  const [date, setDate] = useState('');
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  const today = todayKey();
  const canCreate = can('holiday.create');
  const canDelete = can('holiday.delete');

  const upcomingFixed = useMemo(() => {
    const out = [];
    let d = today;
    let guard = 0;
    while (out.length < 6 && guard < 200) {
      d = addDays(d, 1);
      if (isFixedHoliday(d)) out.push(d);
      guard++;
    }
    return out;
  }, [today]);

  const upcomingBank = useMemo(
    () => (bankHolidays || []).filter((h) => h.date >= today).slice(0, 6),
    [bankHolidays, today]
  );

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (!date) {
      setError('Please select a date.');
      return;
    }
    await addHoliday(date, title.trim() || 'College holiday');
    pushNotification({
      title: `Holiday declared on ${fmtDate(date)}`,
      body: title.trim() || 'College holiday',
      link: '/holidays',
      audienceRole: 'student'
    });
    pushNotification({
      title: `Holiday declared on ${fmtDate(date)}`,
      body: title.trim() || 'College holiday',
      link: '/holidays'
    });
    setDate('');
    setTitle('');
  };

  const doClear = async () => {
    await clearAll();
    setConfirmClear(false);
  };

  return (
    <div>
      <div className="page-head">
        <h1>Holidays</h1>
        <p>Fixed and extra holidays for the institute</p>
      </div>

      <div className="note-box" style={{ marginBottom: 16 }}>
        <strong>Automatic holidays:</strong> every Sunday (red), the 1st and 3rd Saturday of each month
        (yellow), and bank holidays from the configured holiday calendar (red) apply without manual entry.
        Extra college holidays declared below are shown in yellow. When several rules land on the same
        date, one reason wins (Sunday, then bank holiday, then college holiday, then Saturday) — no
        duplicates are created.
        <br />
        <strong>Note:</strong> Declarations made on this page are stored only in this browser (session-local) —
        they are not shared institute holidays and do not reach other users&apos; calendars. Shared holiday
        requests are submitted by teachers/students and decided by the Principal on the Requests page.
      </div>

      <div className="grid-2 holidays-grid">
        <div className="card" style={{ padding: '20px 22px' }}>
          <h3 className="section-title">Extra holidays ({extraHolidays.length})</h3>
          <p className="section-sub">Declared holidays beyond the fixed schedule</p>

          {canCreate ? (
            <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 18 }}>
              {error && (
                <div className="error-banner" role="alert">
                  {error}
                </div>
              )}
              <div className="form-row">
                <Input
                  label="Date"
                  name="holidayDate"
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
                <Input
                  label="Reason / title"
                  name="holidayTitle"
                  placeholder="College holiday"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Button type="submit" variant="primary">
                  <CalendarPlus size={15} /> Mark holiday
                </Button>
                <Button type="button" variant="danger" onClick={() => setConfirmClear(true)} disabled={!extraHolidays.length}>
                  <Trash2 size={14} /> Clear all
                </Button>
              </div>
            </form>
          ) : (
            <p style={{ color: 'var(--muted)', fontSize: 13 }}>
              You can view holidays. Only administrators can add or remove extra holidays.
            </p>
          )}

          {extraHolidays.length === 0 ? (
            <p style={{ color: 'var(--muted)' }}>No extra holidays declared yet.</p>
          ) : (
            <div>
              {extraHolidays.map((h) => (
                <div
                  key={h.date}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 8,
                    padding: '10px 2px',
                    borderBottom: '1px solid #f0f3f8'
                  }}
                >
                  <span>
                    <strong style={{ color: 'var(--navy)' }}>{fmtDate(h.date)}</strong>{' '}
                    <span style={{ color: 'var(--muted)' }}>· {h.title || 'College holiday'}</span>{' '}
                    <span className="pill pill-offday">College holiday</span>
                  </span>
                  {canDelete && (
                    <Button size="sm" variant="danger" onClick={() => removeHoliday(h.date)} aria-label={`Remove holiday ${h.date}`}>
                      <Trash2 size={13} /> Remove
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card" style={{ padding: '20px 22px', alignSelf: 'start' }}>
          <h3 className="section-title">Upcoming fixed holidays</h3>
          <p className="section-sub">Next 3 months · automatically applied</p>
          {upcomingFixed.map((d) => (
            <div
              key={d}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                padding: '9px 2px',
                borderBottom: '1px solid #f0f3f8',
                fontSize: 13.5
              }}
            >
              <strong style={{ color: 'var(--navy)' }}>{fmtDate(d)}</strong>
              <span className="pill pill-offday">Off day (Saturday)</span>
            </div>
          ))}
          <p style={{ color: 'var(--muted)', fontSize: 12.5, marginTop: 14 }}>
            Sundays are weekly off and are shown in red in all calendars. Other Saturdays are working days
            unless declared as college holidays above.
          </p>
        </div>
      </div>

      <div className="card" style={{ padding: '20px 22px', marginTop: 16 }}>
        <h3 className="section-title">Upcoming bank holidays</h3>
        <p className="section-sub">Automatically identified from the configured holiday calendar · shown in red</p>
        {upcomingBank.length === 0 ? (
          <p style={{ color: 'var(--muted)', fontSize: 13 }}>
            No bank holidays are loaded right now. They are fetched automatically from the configured
            holiday-calendar source (state-specific dates need the institute&apos;s state code configured
            at deployment); Sundays, 1st/3rd Saturdays and college holidays still apply.
          </p>
        ) : (
          upcomingBank.map((h) => (
            <div
              key={h.date}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '9px 2px',
                borderBottom: '1px solid #f0f3f8',
                fontSize: 13.5
              }}
            >
              <strong style={{ color: 'var(--navy)' }}>{fmtDate(h.date)}</strong>
              <span style={{ color: 'var(--muted)' }}>{h.title || 'Bank holiday'}</span>
              <span className="pill pill-bank-holiday">Bank holiday</span>
            </div>
          ))
        )}
      </div>

      <Modal
        open={confirmClear}
        onClose={() => setConfirmClear(false)}
        title="Clear all extra holidays"
        footer={
          <>
            <Button onClick={() => setConfirmClear(false)}>Cancel</Button>
            <Button variant="danger" onClick={doClear}>
              Clear all
            </Button>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          Remove all {extraHolidays.length} extra holidays? Fixed holidays (1st &amp; 3rd Saturday) and Sundays will
          still apply.
        </p>
      </Modal>
    </div>
  );
};
