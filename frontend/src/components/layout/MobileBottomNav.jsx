import { NavLink } from 'react-router-dom';
import { Menu } from 'lucide-react';
import { useAuth } from '../../app/providers/AuthProvider';
import { MENU_ITEMS } from './Sidebar';

// Mobile-only bottom navigation (rendered inside the app shell; hidden on
// desktop via CSS). It reuses the exact same role-filtered MENU_ITEMS as the
// sidebar — no new routes, features or permissions — showing the four most
// relevant destinations for the signed-in role plus a "More" button that
// opens the existing navigation drawer with every other permitted item.
const PRIMARY_PRIORITY = {
  admin: ['dashboard', 'students', 'teachers', 'trades', 'assign', 'principals', 'holidays', 'profile'],
  principal: ['dashboard', 'students', 'teachers', 'trades', 'assign', 'holidays', 'requests', 'profile'],
  teacher: ['dashboard', 'trades', 'requests', 'profile', 'holidays'],
  student: ['dashboard', 'students', 'trades', 'profile', 'holidays', 'requests'],
};

export const MobileBottomNav = ({ onOpenNav }) => {
  const { user } = useAuth();
  const visible = MENU_ITEMS.filter((m) => m.roles.includes(user?.role));
  const priority = PRIMARY_PRIORITY[user?.role] || visible.map((m) => m.key);
  const primary = priority
    .map((key) => visible.find((m) => m.key === key))
    .filter(Boolean)
    .slice(0, 4);

  const studentsTo =
    user?.role === 'student' && user?.studentId ? `/students/${user.studentId}` : '/students';

  return (
    <nav className="mobile-bottom-nav" aria-label="Mobile navigation">
      {primary.map((item) => {
        const Icon = item.icon;
        const to = item.key === 'students' ? studentsTo : item.to;
        const label =
          item.key === 'students' && user?.role === 'student' ? item.studentLabel : item.label;
        return (
          <NavLink
            key={item.key}
            to={to}
            className={({ isActive }) => `mbn-item${isActive ? ' active' : ''}`}
            aria-label={label}
          >
            <Icon size={21} aria-hidden="true" />
            <span className="mbn-label">{label}</span>
          </NavLink>
        );
      })}
      <button type="button" className="mbn-item mbn-more" onClick={onOpenNav} aria-label="Open full navigation menu">
        <Menu size={21} aria-hidden="true" />
        <span className="mbn-label">More</span>
      </button>
    </nav>
  );
};
