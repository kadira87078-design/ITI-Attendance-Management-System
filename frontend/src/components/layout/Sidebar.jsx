import { NavLink } from 'react-router-dom';
import {
  LayoutDashboard,
  Users,
  GraduationCap,
  CalendarDays,
  UserCog,
  UserRoundCheck,
  Layers,
  FileText,
  UserRound,
  ShieldCheck,
  ScrollText,
  Database as DatabaseIcon
} from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';

export const MENU_ITEMS = [
  { key: 'dashboard', label: 'Dashboard', to: '/dashboard', icon: LayoutDashboard, roles: ['admin', 'principal', 'teacher', 'student'] },
  { key: 'students', label: 'Students', studentLabel: 'My Attendance', to: '/students', icon: Users, roles: ['admin', 'principal', 'teacher', 'student'] },
  { key: 'trades', label: 'Trades', to: '/trades', icon: GraduationCap, roles: ['admin', 'principal', 'teacher', 'student'] },
  { key: 'holidays', label: 'Holidays', to: '/holidays', icon: CalendarDays, roles: ['admin', 'principal', 'teacher', 'student'] },
  { key: 'teachers', label: 'Teachers', to: '/teachers', icon: UserCog, roles: ['admin', 'principal'] },
  { key: 'principals', label: 'Principals', to: '/principals', icon: ShieldCheck, roles: ['admin'] },
  { key: 'batches', label: 'Batches', to: '/batches', icon: Layers, roles: ['admin', 'principal', 'teacher'] },
  { key: 'assignments', label: 'Assignments', to: '/assignments', icon: UserRoundCheck, roles: ['admin', 'principal'] },
  { key: 'requests', label: 'Requests', to: '/requests', icon: FileText, roles: ['admin', 'principal', 'teacher', 'student'] },
  { key: 'audit', label: 'Audit Logs', to: '/audit-logs', icon: ScrollText, roles: ['admin', 'principal'] },
  { key: 'database', label: 'Database', to: '/database', icon: DatabaseIcon, roles: ['admin', 'principal'] },
  { key: 'profile', label: 'My Profile', to: '/profile', icon: UserRound, roles: ['admin', 'principal', 'teacher', 'student'] }
];

export const Sidebar = () => {
  const { user } = useAuth();
  const items = MENU_ITEMS.filter((m) => m.roles.includes(user?.role));
  const studentsTo =
    user?.role === 'student' && user?.studentId ? `/students/${user.studentId}` : '/students';

  return (
    <aside className="side" aria-label="Primary">
      <div className="side-brand">
        <img src="/assets/logo.png" alt="Lalji Mehrotra Technical Institute logo" />
        <div className="b-txt">
          <div className="b-name">Lalji Mehrotra Technical Institute</div>
          <div className="b-sub">Attendance System</div>
        </div>
      </div>
      <nav className="side-nav">
        {items.map((item) => {
          const Icon = item.icon;
          const to = item.key === 'students' ? studentsTo : item.to;
          // ADMIN has no Holiday Requests access; this entry reaches only
          // the pre-existing student-addition workflow on the same page.
          const label =
            item.key === 'requests' && user?.role === 'admin'
              ? 'Student Addition Requests'
              : item.key === 'students' && user?.role === 'student'
                ? item.studentLabel
                : item.label;
          return (
            <NavLink
              key={item.key}
              to={to}
              className={({ isActive }) => `side-link${isActive ? ' active' : ''}`}
              aria-label={label}
            >
              <Icon size={19} aria-hidden="true" />
              <span>{label}</span>
            </NavLink>
          );
        })}
      </nav>
      <div className="side-foot">
        Lalji Mehrotra Technical Institute
        <br />
        Attendance System
      </div>
    </aside>
  );
};
