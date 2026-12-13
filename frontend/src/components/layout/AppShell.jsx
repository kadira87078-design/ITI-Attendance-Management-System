import { Outlet } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Navbar } from './Navbar';
import { ErrorBoundary } from '../../app/ErrorBoundary';

export const AppShell = () => (
  <div className="app-shell">
    <Sidebar />
    <div className="app-main">
      <Navbar />
      <main className="app-content">
        <ErrorBoundary>
          <Outlet />
        </ErrorBoundary>
        <p className="footer-note">
          Lalji Mehrotra Technical Institute · Attendance System · ISO Certified 21001:2018
        </p>
      </main>
    </div>
  </div>
);
