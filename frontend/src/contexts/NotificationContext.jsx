import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../app/providers/AuthProvider';
import { callFunction } from '../services/api';

const KEY = 'lmti-notifications';
const NotificationContext = createContext(null);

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

const seedWelcome = () => [
  {
    id: 'seed-1',
    title: 'Holiday declared: Institute Foundation Day',
    body: 'The institute will remain closed on the foundation day.',
    link: '/holidays',
    audienceRole: null,
    audienceUserId: null,
    read: false,
    createdAt: new Date(Date.now() - 1000 * 60 * 60 * 5).toISOString()
  }
];

export const NotificationProvider = ({ children }) => {
  const { user } = useAuth();
  const [items, setItems] = useState(() => {
    const existing = load();
    return existing.length ? existing : seedWelcome();
  });

  // Persistent server notifications (e.g. holiday requests for principals),
  // fetched from the backend and merged with the local session items.
  // Server read-state wins for server documents (de-duplicated by id).
  useEffect(() => {
    if (!user) return undefined;
    let cancelled = false;
    callFunction('listMyNotifications', {})
      .then((res) => {
        if (cancelled) return;
        const serverItems = (res?.notifications || []).map((n) => ({
          ...n,
          id: String(n.id),
          read: !!n.read,
          createdAt:
            typeof n.createdAt === 'string'
              ? n.createdAt
              : new Date(n.createdAt || Date.now()).toISOString(),
        }));
        if (!serverItems.length) return;
        setItems((prev) => {
          const byId = new Map(prev.map((i) => [i.id, i]));
          serverItems.forEach((s) => byId.set(s.id, s));
          const merged = [...byId.values()].sort((a, b) =>
            String(b.createdAt || '').localeCompare(String(a.createdAt || '')),
          );
          save(merged);
          return merged;
        });
      })
      .catch(() => {
        // Local/session notifications still work if the fetch fails.
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  const visible = useMemo(() => {
    if (!user) return [];
    return items.filter((n) => {
      if (n.audienceUserId) return n.audienceUserId === user.id || n.audienceUserId === user.username;
      if (n.audienceRole) return n.audienceRole === user.role;
      return true;
    });
  }, [items, user]);

  const unreadCount = visible.filter((n) => !n.read).length;

  const push = useCallback((n) => {
    const item = {
      id: `nt-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      read: false,
      createdAt: new Date().toISOString(),
      audienceRole: null,
      audienceUserId: null,
      link: '/dashboard',
      ...n
    };
    const next = [item, ...load()];
    save(next);
    setItems(next);
    return item;
  }, []);

  const isServerNotification = (id) => id && !String(id).startsWith('nt-') && id !== 'seed-1';

  const markAllRead = useCallback(() => {
    if (!user) return;
    callFunction('markAllNotificationsRead', {}).catch(() => {});
    const next = load().map((n) => {
      const mine =
        (n.audienceUserId && (n.audienceUserId === user.id || n.audienceUserId === user.username)) ||
        (n.audienceRole && n.audienceRole === user.role) ||
        (!n.audienceUserId && !n.audienceRole);
      return mine ? { ...n, read: true } : n;
    });
    save(next);
    setItems(next);
  }, [user]);

  const markRead = useCallback(
    (id) => {
      if (isServerNotification(id)) {
        callFunction('markNotificationRead', { notificationId: id }).catch(() => {});
      }
      const next = load().map((n) => (n.id === id ? { ...n, read: true } : n));
      save(next);
      setItems(next);
    },
    []
  );

  return (
    <NotificationContext.Provider value={{ notifications: visible, unreadCount, push, markAllRead, markRead }}>
      {children}
    </NotificationContext.Provider>
  );
};

export const useNotifications = () => {
  const ctx = useContext(NotificationContext);
  if (!ctx) throw new Error('useNotifications must be used within NotificationProvider');
  return ctx;
};
