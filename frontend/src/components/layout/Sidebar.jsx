import { NavLink, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  Users,
  GraduationCap,
  CalendarDays,
  UserCog,
  UserRoundCheck,
  FileText,
  UserRound,
  ShieldCheck,
  LogOut,
  X
} from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';

export const MENU_ITEMS = [
  { key: 'dashboard', label: 'Dashboard', to: '/dashboard', icon: LayoutDashboard, roles: ['admin', 'principal', 'teacher', 'student'] },
  { key: 'students', label: 'Students', studentLabel: 'My Attendance', to: '/students', icon: Users, roles: ['admin', 'principal', 'student'] },
  { key: 'trades', label: 'Trades', to: '/trades', icon: GraduationCap, roles: ['admin', 'principal', 'teacher', 'student'] },
  { key: 'holidays', label: 'Holidays', to: '/holidays', icon: CalendarDays, roles: ['admin', 'principal', 'teacher', 'student'] },
  { key: 'teachers', label: 'Teachers', to: '/teachers', icon: UserCog, roles: ['admin', 'principal'] },
  { key: 'principals', label: 'Principals', to: '/principals', icon: ShieldCheck, roles: ['admin'] },
  { key: 'assign', label: 'Assign', to: '/assign', icon: UserRoundCheck, roles: ['admin', 'principal'] },
  { key: 'requests', label: 'Requests', to: '/requests', icon: FileText, roles: ['principal', 'teacher', 'student'] },
  { key: 'profile', label: 'My Profile', to: '/profile', icon: UserRound, roles: ['admin', 'principal', 'teacher', 'student'] }
];

export const Sidebar = ({ open = false, onClose }) => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const items = MENU_ITEMS.filter((m) => m.roles.includes(user?.role));
  const studentsTo =
    user?.role === 'student' && user?.studentId ? `/students/${user.studentId}` : '/students';

  // Mobile More-menu logout (rendered only at mobile widths via CSS; the
  // desktop sidebar is unchanged). Reuses the same logout flow as the
  // navbar user menu, with a simple confirmation first.
  const handleMobileLogout = () => {
    if (!window.confirm('Log out of the Attendance System?')) return;
    onClose?.();
    logout();
    navigate('/login', { replace: true });
  };

  return (
    <>
      <div
        className={`side-overlay${open ? ' open' : ''}`}
        onClick={onClose}
        aria-hidden="true"
      />
      <aside id="app-sidebar" className={`side${open ? ' open' : ''}`} aria-label="Primary">
        <div className="side-brand">
          <img src="/assets/logo.png" alt="Lalji Mehrotra Technical Institute logo" />
          <div className="b-txt">
            <div className="b-name">Lalji Mehrotra Technical Institute</div>
            <div className="b-sub">Attendance System</div>
          </div>
          <button
            type="button"
            className="side-close icon-btn"
            aria-label="Close navigation menu"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>
        <nav className="side-nav">
          {items.map((item) => {
            const Icon = item.icon;
            const to = item.key === 'students' ? studentsTo : item.to;
            const label =
              item.key === 'students' && user?.role === 'student' ? item.studentLabel : item.label;
            return (
              <NavLink
                key={item.key}
                to={to}
                onClick={onClose}
                className={({ isActive }) => `side-link${isActive ? ' active' : ''}`}
                aria-label={label}
              >
                <Icon size={19} aria-hidden="true" />
                <span>{label}</span>
              </NavLink>
            );
          })}
        </nav>
        <button
          type="button"
          className="side-link side-logout-mobile"
          onClick={handleMobileLogout}
          aria-label="Logout"
        >
          <LogOut size={19} aria-hidden="true" />
          <span>Logout</span>
        </button>
        <div className="side-foot">
          Lalji Mehrotra Technical Institute
          <br />
          Attendance System
        </div>
      </aside>
    </>
  );
};
