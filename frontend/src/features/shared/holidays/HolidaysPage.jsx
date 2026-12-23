import { useEffect, useMemo, useState } from 'react';
import { CalendarPlus, Globe2, Trash2 } from 'lucide-react';
import { useAuth } from '../../../app/providers/AuthProvider';
import { useHolidays } from '../../../contexts/HolidayContext';
import { useNotifications } from '../../../contexts/NotificationContext';
import { tradeService } from '../../../services/tradeService';
import { Button } from '../../../components/common/Button';
import { Input, Select } from '../../../components/common/Input';
import { Modal } from '../../../components/common/Modal';
import { fmtDate, todayKey, addDays, isFixedHoliday } from '../../../utils/dateUtils';

export const HolidaysPage = () => {
  const { can } = useAuth();
  const { extraHolidays, bankHolidays, addHoliday, removeHoliday, clearAll } = useHolidays();
  const { push: pushNotification } = useNotifications();

  const [date, setDate] = useState('');
  const [title, setTitle] = useState('');
  const [scope, setScope] = useState('GLOBAL');
  const [tradeIds, setTradeIds] = useState([]);
  const [trades, setTrades] = useState([]);
  const [tradesError, setTradesError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  const today = todayKey();
  const canCreate = can('holiday.create');
  const canDelete = can('holiday.delete');

  useEffect(() => {
    if (!canCreate) return;
    let alive = true;
    (async () => {
      try {
        const list = await tradeService.getTrades();
        if (alive) setTrades(list || []);
      } catch (err) {
        if (alive) setTradesError(err.message || 'Could not load trades.');
      }
    })();
    return () => {
      alive = false;
    };
  }, [canCreate]);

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

  const toggleTrade = (code) => {
    setTradeIds((current) =>
      current.includes(code) ? current.filter((c) => c !== code) : [...current, code]
    );
  };

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (!date) {
      setError('Please select a date.');
      return;
    }
    if (scope === 'TRADE' && tradeIds.length === 0) {
      setError('Select at least one trade for a trade-specific holiday.');
      return;
    }
    setSubmitting(true);
    try {
      const holidayTitle = title.trim() || 'College holiday';
      const scopedTradeIds = scope === 'TRADE' ? tradeIds : [];
      await addHoliday(date, holidayTitle, scope, scopedTradeIds);
      pushNotification({
        title: `Holiday declared on ${fmtDate(date)}`,
        body:
          scope === 'TRADE'
            ? `${holidayTitle} (${scopedTradeIds.join(', ')} only)`
            : holidayTitle,
        link: '/holidays',
        audienceRole: 'student'
      });
      pushNotification({
        title: `Holiday declared on ${fmtDate(date)}`,
        body:
          scope === 'TRADE'
            ? `${holidayTitle} (${scopedTradeIds.join(', ')} only)`
            : holidayTitle,
        link: '/holidays'
      });
      setDate('');
      setTitle('');
      setScope('GLOBAL');
      setTradeIds([]);
    } catch (err) {
      setError(err.message || 'Could not save the holiday.');
    } finally {
      setSubmitting(false);
    }
  };

  const doClear = async () => {
    try {
      await clearAll();
    } catch (err) {
      setError(err.message || 'Could not clear holidays.');
    }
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
        Extra college holidays declared below are shown in yellow. An <strong>institute-wide</strong> holiday
        applies to every trade; a <strong>trade-specific</strong> holiday applies only to students and staff
        of the selected trade(s). When several rules land on the same date, one reason wins (Sunday, then
        bank holiday, then college holiday, then Saturday) — no duplicates are created.
        <br />
        <strong>Note:</strong> Declarations made on this page are shared institute holidays stored in
        Firestore and appear on every user&apos;s calendar. Holiday requests submitted by teachers/students
        become shared holidays when the Principal approves them on the Requests page.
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
              <div className="form-row">
                <Select
                  label="Applies to"
                  name="holidayScope"
                  value={scope}
                  onChange={(e) => setScope(e.target.value)}
                >
                  <option value="GLOBAL">Institute-wide (all trades)</option>
                  <option value="TRADE">Trade-specific</option>
                </Select>
                {scope === 'TRADE' && (
                  <div>
                    <div className="field" style={{ marginBottom: 6 }}>Trades</div>
                    {tradesError && (
                      <div className="error-banner" role="alert" style={{ marginBottom: 6 }}>
                        {tradesError}
                      </div>
                    )}
                    {trades.length === 0 ? (
                      <p style={{ color: 'var(--muted)', fontSize: 12.5, margin: 0 }}>
                        No trades available. Create a trade first.
                      </p>
                    ) : (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                        {trades.map((t) => (
                          <label
                            key={t.code}
                            style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 13 }}
                          >
                            <input
                              type="checkbox"
                              checked={tradeIds.includes(t.code)}
                              onChange={() => toggleTrade(t.code)}
                            />
                            {t.code} — {t.name || t.tradeName}
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Button type="submit" variant="primary" disabled={submitting}>
                  <CalendarPlus size={15} /> {submitting ? 'Saving…' : 'Mark holiday'}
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
              {extraHolidays.map((h) => {
                const tradeScoped = String(h.scope || 'GLOBAL').toUpperCase() === 'TRADE';
                const ids = Array.isArray(h.tradeIds) ? h.tradeIds : [];
                return (
                  <div
                    key={h.id || `${h.date}-${h.title}`}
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
                      {tradeScoped ? (
                        <span className="pill pill-holiday">
                          <Globe2 size={12} style={{ verticalAlign: -2 }} /> Trade holiday{ids.length ? `: ${ids.join(', ')}` : ''}
                        </span>
                      ) : (
                        <span className="pill pill-offday">Institute-wide holiday</span>
                      )}
                    </span>
                    {canDelete && (
                      <Button
                        size="sm"
                        variant="danger"
                        onClick={() => removeHoliday(h.date, h.id || null)}
                        aria-label={`Remove holiday ${h.date} ${h.title || ''}`}
                      >
                        <Trash2 size={13} /> Remove
                      </Button>
                    )}
                  </div>
                );
              })}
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
