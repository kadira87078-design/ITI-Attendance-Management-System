import { Link, Navigate, Route, Routes } from 'react-router-dom';
import { ProtectedRoute } from './ProtectedRoute';
import { RoleRoute } from './RoleRoute';
import { AppShell } from '../../components/layout/AppShell';
import { Login } from '../../features/auth/pages/Login';
import { ForgotPassword } from '../../features/auth/pages/ForgotPassword';
import { DashboardPage } from '../../features/shared/dashboard/DashboardPage';
import { StudentsPage } from '../../features/shared/students/StudentsPage';
import { StudentDetailPage } from '../../features/shared/students/StudentDetailPage';
import { ImportStudentsPage } from '../../features/shared/students/ImportStudentsPage';
import { TradesPage } from '../../features/shared/trades/TradesPage';
import { TradeDetailPage } from '../../features/shared/trades/TradeDetailPage';
import { HolidaysPage } from '../../features/shared/holidays/HolidaysPage';
import { TeachersPage } from '../../features/shared/teachers/TeachersPage';
import { PrincipalsPage } from '../../features/shared/principals/PrincipalsPage';
import { AssignmentsPage } from '../../features/shared/assignments/AssignmentsPage';
import { RequestsPage } from '../../features/shared/requests/RequestsPage';
import { ProfilePage } from '../../features/shared/profile/ProfilePage';
import { useAuth } from '../providers/AuthProvider';

const NotFound = () => (
  <div className="not-allowed card">
    <h1>404</h1>
    <p>Page not found.</p>
    <Link className="btn btn-primary" to="/dashboard" style={{ marginTop: 14, display: 'inline-flex' }}>Go to Dashboard</Link>
  </div>
);

// The general Students Section does not exist for TEACHER: any direct
// /students navigation is redirected to the Dashboard (students remain
// visible to teachers only inside their assigned Trade details).
const StudentsRoute = () => {
  const { user } = useAuth();
  if (user?.role === 'teacher') return <Navigate to="/dashboard" replace />;
  return <StudentsPage />;
};

export const AppRouter = () => (
  <Routes>
    <Route path="/login" element={<Login />} />
    <Route path="/forgot-password" element={<ForgotPassword />} />
    <Route path="/" element={<ProtectedRoute><AppShell /></ProtectedRoute>}>
      <Route index element={<Navigate to="/dashboard" replace />} />
      <Route path="dashboard" element={<DashboardPage />} />
      <Route path="students" element={<StudentsRoute />} />
      <Route path="students/:id" element={<StudentDetailPage />} />
      <Route path="import-students" element={<RoleRoute roles={['admin']}><ImportStudentsPage /></RoleRoute>} />
      <Route path="trades" element={<TradesPage />} />
      <Route path="trades/:code" element={<TradeDetailPage />} />
      <Route path="holidays" element={<HolidaysPage />} />
      <Route path="teachers" element={<RoleRoute roles={['admin', 'principal']}><TeachersPage /></RoleRoute>} />
      <Route path="principals" element={<RoleRoute roles={['admin']}><PrincipalsPage /></RoleRoute>} />
      <Route path="assign" element={<RoleRoute roles={['admin', 'principal']}><AssignmentsPage /></RoleRoute>} />
      {/* Legacy path: Assignment section was renamed to Assign. */}
      <Route path="assignments" element={<Navigate to="/assign" replace />} />
      {/* ADMIN has no access to this page (both Holiday Requests and the
          Student Addition section are removed from the ADMIN surface;
          backend and rules deny ADMIN on both workflows). */}
      <Route path="requests" element={<RoleRoute roles={['principal', 'teacher', 'student']}><RequestsPage /></RoleRoute>} />
      <Route path="profile" element={<ProfilePage />} />
      <Route path="*" element={<NotFound />} />
    </Route>
    <Route path="*" element={<Navigate to="/login" replace />} />
  </Routes>
);
