import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Bell, ChevronDown, LogOut, Menu, UserRound } from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import { useNotifications } from '../../contexts/NotificationContext';
import { Avatar } from '../common/Avatar';
import { fmtShort } from '../../utils/dateUtils';

const CRUMBS = {
  '/dashboard': 'Dashboard',
  '/students': 'Students',
  '/trades': 'Trades',
  '/holidays': 'Holidays',
  '/teachers': 'Teachers',
  '/assign': 'Assign',
  '/requests': 'Requests',
  '/profile': 'My Profile'
};

const crumbFor = (pathname) => {
  if (pathname.startsWith('/students/')) return 'Student Detail';
  if (pathname.startsWith('/trades/')) return 'Trade Detail';
  return CRUMBS[pathname] || 'Dashboard';
};

const timeAgo = (iso) => {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
};

export const Navbar = ({ navOpen = false, onOpenNav }) => {
  const { user, logout } = useAuth();
  const { notifications, unreadCount, markAllRead, markRead } = useNotifications();
  const [openMenu, setOpenMenu] = useState(null);
  const navigate = useNavigate();
  const location = useLocation();
  const wrapRef = useRef(null);

  useEffect(() => {
    const onDoc = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpenMenu(null);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  useEffect(() => setOpenMenu(null), [location.pathname]);

  useEffect(() => {
    document.title = `${crumbFor(location.pathname)} | Lalji Mehrotra Technical Institute Attendance System`;
  }, [location.pathname]);

  const handleLogout = () => {
    logout();
    navigate('/login', { replace: true });
  };

  const openNotification = (n) => {
    markRead(n.id);
    setOpenMenu(null);
    navigate(n.link || '/dashboard');
  };

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="icon-btn menu-btn"
          aria-label="Open navigation menu"
          aria-controls="app-sidebar"
          aria-expanded={navOpen}
          onClick={onOpenNav}
        >
          <Menu size={19} />
        </button>
        <nav className="crumb" aria-label="Breadcrumb">
          <span className="crumb-inst">Lalji Mehrotra Technical Institute</span>
          <span aria-hidden="true">/</span>
          <strong>{crumbFor(location.pathname)}</strong>
        </nav>
      </div>

      <div className="topbar-right" ref={wrapRef}>
        <div className="dropdown">
          <button
            type="button"
            className="icon-btn"
            aria-label={`Notifications, ${unreadCount} unread`}
            onClick={() => setOpenMenu(openMenu === 'bell' ? null : 'bell')}
          >
            <Bell size={18} />
            {unreadCount > 0 && <span className="badge-dot">{unreadCount}</span>}
          </button>
          {openMenu === 'bell' && (
            <div className="dropdown-menu" role="menu" aria-label="Notifications">
              <div className="dd-head">
                <span>Notifications</span>
                {unreadCount > 0 && (
                  <button type="button" className="btn btn-sm" onClick={markAllRead}>
                    Mark all as read
                  </button>
                )}
              </div>
              {notifications.length === 0 && (
                <div className="empty-state" style={{ padding: 20 }}>
                  No notifications yet
                </div>
              )}
              {notifications.slice(0, 12).map((n) => (
                <button
                  key={n.id}
                  type="button"
                  className={`dd-item${n.read ? '' : ' unread'}`}
                  onClick={() => openNotification(n)}
                >
                  <div className="nt-title">{n.title}</div>
                  {n.body && <div style={{ color: 'var(--muted)' }}>{n.body}</div>}
                  <div className="nt-time">
                    {fmtShort(n.createdAt?.slice(0, 10))} · {timeAgo(n.createdAt)}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="dropdown">
          <button
            type="button"
            className="user-chip"
            aria-haspopup="menu"
            aria-expanded={openMenu === 'user'}
            onClick={() => setOpenMenu(openMenu === 'user' ? null : 'user')}
          >
            <Avatar name={user?.name} />
            <span className="u-txt" style={{ textAlign: 'left' }}>
              <span className="u-name">{user?.name}</span>
              <br />
              <span className="u-role">{user?.role}</span>
            </span>
            <ChevronDown size={15} style={{ color: 'var(--muted)' }} />
          </button>
          {openMenu === 'user' && (
            <div className="dropdown-menu" style={{ width: 220 }} role="menu" aria-label="User menu">
              <Link className="dd-item" to="/profile" style={{ display: 'flex', gap: 9, alignItems: 'center' }}>
                <UserRound size={16} /> My Profile
              </Link>
              <button
                type="button"
                className="dd-item"
                style={{ display: 'flex', gap: 9, alignItems: 'center' }}
                onClick={handleLogout}
              >
                <LogOut size={16} /> Logout
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
