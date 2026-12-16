import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { REQUEST_STATUSES } from '../constants/statuses';
import { todayKey } from '../utils/dateUtils';
import { useAuth } from '../app/providers/AuthProvider';
import { holidayRequestService } from '../services/holidayRequestService';

// Backend-backed holiday requests (Firestore `holiday_requests` via the
// trusted backend). This replaces the former sessionStorage store: legacy
// browser-local requests are intentionally ignored (not migrated).
// TEACHER/STUDENT see only their own requests; PRINCIPAL sees all and is
// the sole approver; ADMIN has no holiday-request access (list is not
// attempted for ADMIN and the backend would deny it).
const RequestContext = createContext(null);

const STATUS_BY_BACKEND = {
  PENDING: REQUEST_STATUSES.PENDING,
  APPROVED: REQUEST_STATUSES.APPROVED,
  REJECTED: REQUEST_STATUSES.REJECTED,
};

const normalize = (r) => ({
  ...r,
  id: r.requestId || r.id,
  requestId: r.requestId || r.id,
  status: STATUS_BY_BACKEND[r.status] || r.status,
});

export const RequestProvider = ({ children }) => {
  const { user } = useAuth();
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const refreshRequests = useCallback(async () => {
    if (!user || user.role === 'admin') {
      setRequests([]);
      return [];
    }
    setLoading(true);
    try {
      const list = (await holidayRequestService.listHolidayRequests()).map(normalize);
      setRequests(list);
      setError('');
      return list;
    } catch (err) {
      setError(err.message || 'Could not load holiday requests.');
      setRequests([]);
      return [];
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    refreshRequests();
  }, [refreshRequests]);

  const createRequest = useCallback(
    async (data) => {
      const result = await holidayRequestService.submitHolidayRequest(data);
      await refreshRequests();
      return {
        ...data,
        id: result.requestId,
        requestId: result.requestId,
        status: result.status || REQUEST_STATUSES.PENDING,
      };
    },
    [refreshRequests],
  );

  const decideRequest = useCallback(
    async (id, decision, remark) => {
      await holidayRequestService.decideHolidayRequest(id, String(decision).toUpperCase(), remark);
      const list = await refreshRequests();
      return list.find((r) => r.id === id) || null;
    },
    [refreshRequests],
  );

  const pendingCount = requests.filter((r) => r.status === REQUEST_STATUSES.PENDING).length;

  return (
    <RequestContext.Provider
      value={{ requests, loading, error, createRequest, decideRequest, refreshRequests, pendingCount }}
    >
      {children}
    </RequestContext.Provider>
  );
};

export const useRequests = () => {
  const ctx = useContext(RequestContext);
  if (!ctx) throw new Error('useRequests must be used within RequestProvider');
  return ctx;
};

export { todayKey };
