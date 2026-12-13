import { Link } from 'react-router-dom';
import { useAuth } from '../providers/AuthProvider';

export const RoleRoute = ({ children, roles }) => {
  const { user } = useAuth();
  if (!user) return null;
  if (roles && !roles.includes(user.role)) {
    return (
      <div className="not-allowed card">
        <h1>403</h1>
        <p>
          <strong>Not allowed.</strong> Your role ({user.role}) cannot access this page.
        </p>
        <Link className="btn btn-primary" to="/dashboard" style={{ marginTop: 14, display: 'inline-flex' }}>
          Go to Dashboard
        </Link>
      </div>
    );
  }
  return children;
};
