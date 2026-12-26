import { useEffect } from 'react';
import { AuthProvider, useAuth } from './providers/AuthProvider';
import { FirebaseProvider } from './providers/FirebaseProvider';
import { HolidayProvider } from '../contexts/HolidayContext';
import { RequestProvider } from '../contexts/RequestContext';
import { NotificationProvider } from '../contexts/NotificationContext';
import { AppRouter } from './router/AppRouter';
import { ErrorBoundary } from './ErrorBoundary';

// Dismisses the inline initial loading screen (index.html #initial-splash)
// as soon as authentication initialization completes — i.e. the app is
// ready to route to Login (logged out) or the role dashboard (signed in).
// This runs once on initial load/refresh only; internal navigation never
// re-triggers it, and there is no artificial delay beyond the short fade.
const InitialSplashDismiss = () => {
  const { initializing } = useAuth();
  useEffect(() => {
    if (initializing) return undefined;
    const el = document.getElementById('initial-splash');
    if (!el) return undefined;
    el.classList.add('splash-done');
    const timer = window.setTimeout(() => el.remove(), 350);
    return () => window.clearTimeout(timer);
  }, [initializing]);
  return null;
};

export const App = () => (
  <FirebaseProvider>
    <AuthProvider>
      <InitialSplashDismiss />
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
