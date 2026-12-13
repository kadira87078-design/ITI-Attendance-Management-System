import { createContext, useCallback, useContext, useState } from 'react';
import { REQUEST_STATUSES } from '../constants/statuses';
import { todayKey } from '../utils/dateUtils';

const KEY = 'lmti-requests';
const RequestContext = createContext(null);

const load = () => {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    /* ignore */
  }
  return [];
};

const save = (list) => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
};

export const RequestProvider = ({ children }) => {
  const [requests, setRequests] = useState(load);

  const persist = (list) => {
    save(list);
    setRequests(list);
  };

  const createRequest = useCallback((data) => {
    const req = {
      id: `req-${Date.now()}`,
      status: REQUEST_STATUSES.PENDING,
      createdAt: new Date().toISOString(),
      decidedBy: null,
      decidedAt: null,
      remark: '',
      ...data
    };
    persist([...load(), req]);
    return req;
  }, []);

  const decideRequest = useCallback((id, decision, remark, decidedByName) => {
    const list = load().map((r) =>
      r.id === id
        ? {
            ...r,
            status: decision,
            remark: remark || '',
            decidedBy: decidedByName,
            decidedAt: new Date().toISOString()
          }
        : r
    );
    persist(list);
    return list.find((r) => r.id === id) || null;
  }, []);

  const pendingCount = requests.filter((r) => r.status === REQUEST_STATUSES.PENDING).length;

  return (
    <RequestContext.Provider value={{ requests, createRequest, decideRequest, pendingCount }}>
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
