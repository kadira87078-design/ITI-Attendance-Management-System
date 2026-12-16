import { Link, Navigate, Route, Routes } from 'react-router-dom';
import { ProtectedRoute } from './ProtectedRoute';
import { RoleRoute } from './RoleRoute';
import { AppShell } from '../../components/layout/AppShell';
import { Login } from '../../features/auth/pages/Login';
import { ForgotPassword } from '../../features/auth/pages/ForgotPassword';
import { DashboardPage } from '../../features/shared/dashboard/DashboardPage';
import { StudentsPage } from '../../features/shared/students/StudentsPage';
import { StudentDetailPage } from '../../features/shared/students/StudentDetailPage';
import { TradesPage } from '../../features/shared/trades/TradesPage';
import { TradeDetailPage } from '../../features/shared/trades/TradeDetailPage';
import { HolidaysPage } from '../../features/shared/holidays/HolidaysPage';
import { TeachersPage } from '../../features/shared/teachers/TeachersPage';
import { PrincipalsPage } from '../../features/shared/principals/PrincipalsPage';
import { AuditLogsPage } from '../../features/shared/audit/AuditLogsPage';
import { DatabasePage } from '../../features/shared/database/DatabasePage';
import { BatchesPage } from '../../features/shared/batches/BatchesPage';
import { AssignmentsPage } from '../../features/shared/assignments/AssignmentsPage';
import { RequestsPage } from '../../features/shared/requests/RequestsPage';
import { ProfilePage } from '../../features/shared/profile/ProfilePage';

const NotFound = () => (
  <div className="not-allowed card">
    <h1>404</h1>
    <p>Page not found.</p>
    <Link className="btn btn-primary" to="/dashboard" style={{ marginTop: 14, display: 'inline-flex' }}>Go to Dashboard</Link>
  </div>
);

export const AppRouter = () => (
  <Routes>
    <Route path="/login" element={<Login />} />
    <Route path="/forgot-password" element={<ForgotPassword />} />
    <Route path="/" element={<ProtectedRoute><AppShell /></ProtectedRoute>}>
      <Route index element={<Navigate to="/dashboard" replace />} />
      <Route path="dashboard" element={<DashboardPage />} />
      <Route path="students" element={<StudentsPage />} />
      <Route path="students/:id" element={<StudentDetailPage />} />
      <Route path="trades" element={<TradesPage />} />
      <Route path="trades/:code" element={<TradeDetailPage />} />
      <Route path="holidays" element={<HolidaysPage />} />
      <Route path="teachers" element={<RoleRoute roles={['admin', 'principal']}><TeachersPage /></RoleRoute>} />
      <Route path="principals" element={<RoleRoute roles={['admin']}><PrincipalsPage /></RoleRoute>} />
      <Route path="audit-logs" element={<RoleRoute roles={['admin', 'principal']}><AuditLogsPage /></RoleRoute>} />
      <Route path="database" element={<RoleRoute roles={['admin', 'principal']}><DatabasePage /></RoleRoute>} />
      <Route path="batches" element={<RoleRoute roles={['admin', 'principal', 'teacher']}><BatchesPage /></RoleRoute>} />
      <Route path="assignments" element={<RoleRoute roles={['admin', 'principal']}><AssignmentsPage /></RoleRoute>} />
      {/* ADMIN retains this route ONLY for the pre-existing student-addition
          workflow on the same page; the holiday-request section is not
          rendered for ADMIN and the backend/rules deny ADMIN all holiday
          access. */}
      <Route path="requests" element={<RoleRoute roles={['admin', 'principal', 'teacher', 'student']}><RequestsPage /></RoleRoute>} />
      <Route path="profile" element={<ProfilePage />} />
      <Route path="*" element={<NotFound />} />
    </Route>
    <Route path="*" element={<Navigate to="/login" replace />} />
  </Routes>
);
