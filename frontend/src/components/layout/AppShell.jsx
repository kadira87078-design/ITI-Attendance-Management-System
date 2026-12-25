import { useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Navbar } from './Navbar';
import { MobileBottomNav } from './MobileBottomNav';
import { ErrorBoundary } from '../../app/ErrorBoundary';

export const AppShell = () => {
  const [navOpen, setNavOpen] = useState(false);
  const location = useLocation();

  // Close the mobile navigation drawer whenever the route changes so tapping
  // a destination never leaves the overlay covering the new page.
  useEffect(() => {
    setNavOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!navOpen) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setNavOpen(false);
    };
    window.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [navOpen]);

  return (
    <div className="app-shell">
      <Sidebar open={navOpen} onClose={() => setNavOpen(false)} />
      <div className="app-main">
        <Navbar navOpen={navOpen} onOpenNav={() => setNavOpen(true)} />
        <main className="app-content">
          <ErrorBoundary>
            <Outlet />
          </ErrorBoundary>
          <p className="footer-note">
            Lalji Mehrotra Technical Institute — Attendance System — ISO Certified 21001:2018
          </p>
        </main>
        <MobileBottomNav onOpenNav={() => setNavOpen(true)} />
      </div>
    </div>
  );
};
