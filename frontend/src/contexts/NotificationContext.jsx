import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { useAuth } from '../app/providers/AuthProvider';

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

  const markAllRead = useCallback(() => {
    if (!user) return;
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
