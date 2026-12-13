import { AuthProvider } from './providers/AuthProvider';
import { FirebaseProvider } from './providers/FirebaseProvider';
import { HolidayProvider } from '../contexts/HolidayContext';
import { RequestProvider } from '../contexts/RequestContext';
import { NotificationProvider } from '../contexts/NotificationContext';
import { AppRouter } from './router/AppRouter';
import { ErrorBoundary } from './ErrorBoundary';

export const App = () => (
  <FirebaseProvider>
    <AuthProvider>
      <HolidayProvider>
        <RequestProvider>
          <NotificationProvider>
            <ErrorBoundary>
              <AppRouter />
            </ErrorBoundary>
          </NotificationProvider>
        </RequestProvider>
      </HolidayProvider>
    </AuthProvider>
  </FirebaseProvider>
);
