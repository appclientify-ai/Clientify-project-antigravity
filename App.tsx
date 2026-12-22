import React, { useEffect, useCallback } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { QueryClient } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { createSyncStoragePersister } from '@tanstack/query-sync-storage-persister';
import { AuthProvider, useAuth } from './auth/AuthContext.tsx';
import ProtectedRoute from './components/ProtectedRoute.tsx';
import Navbar from './components/Navbar.tsx';
import Loader from './components/Loader.tsx';
import OfflineBanner from './components/OfflineBanner.tsx';

const Home = React.lazy(() => import('./pages/Home.tsx'));
const Dashboard = React.lazy(() => import('./pages/Primary/Dashboard.tsx'));
const Login = React.lazy(() => import('./auth/Login.tsx'));
const Signup = React.lazy(() => import('./auth/Signup.tsx'));
import { api } from './services/api.ts';
import { getStoredUiSettings, applyUiSettings } from './services/theme.ts';
import { useOffline } from './hooks/useOffline.ts';
import { Toaster } from 'sonner';
import { socketService } from './services/socket.ts';
import { SocketProvider } from './components/SocketProvider.tsx';
import { hydrateGoogleSessionsFromServer } from './services/googleWorkspace.ts';
import { notifyMailSyncUpdates } from './services/gstMailSyncService.ts';
import { triggerInAppNotification } from './components/NotificationCenter.tsx';
import { registerExtensionPortalListeners } from './services/extensionPasswordSync.ts';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: 1000 * 60 * 60 * 24, // 24 hours
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

const localStoragePersister = createSyncStoragePersister({
  storage: typeof window !== 'undefined' ? window.localStorage : undefined,
  key: 'CLIENTIFY_QUERY_CACHE',
});

const AppContent: React.FC = () => {
  const { isAuthenticated, token, hasCheckedAuth, isLoading } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    applyUiSettings(getStoredUiSettings());
    return registerExtensionPortalListeners();
  }, []);

  useEffect(() => {
    if (isAuthenticated) {
      socketService.connect();
      hydrateGoogleSessionsFromServer().catch(() => {});
    } else {
      socketService.disconnect();
    }
  }, [isAuthenticated]);

  useEffect(() => {
    let debounceTimer: any = null;

    const handleDbChange = (e: Event) => {
      api.invalidateCache();
      const customEv = e as CustomEvent;
      const payload = customEv.detail;

      if (payload?.category === 'gst_mail_webhook') {
        if (Array.isArray(payload.entries) && payload.entries.length > 0) {
          notifyMailSyncUpdates(payload.entries);
        }
        if (Number(payload.queuedCount) > 0) {
          triggerInAppNotification(
            `📩 ${payload.queuedCount} New GST Notice / Order Mail`,
            '24x7 Gmail Watcher queued new Notice/Order mail(s) for review.',
            'info',
            '/lit-notice-mail',
            'system'
          );
        }
      }

      if (payload && payload.data && payload.data.name) {
        const category = payload.data.name;
        const itemId = payload.data._id || payload.id;
        const normalizedItem = payload.data.data ? {
          ...payload.data.data,
          id: payload.data._id || itemId,
          _id: payload.data._id || itemId,
          createdAt: payload.data.createdAt,
          updatedAt: payload.data.updatedAt
        } : {
          ...payload.data,
          id: payload.data._id || itemId,
          _id: payload.data._id || itemId
        };

        queryClient.setQueriesData<any>(
          { queryKey: ['category_items', category] },
          (oldData: any) => {
            if (!oldData || !oldData.items) return oldData;
            let updated = [...oldData.items];
            if (payload.type === 'delete') {
              updated = updated.filter((item: any) => item._id !== itemId && item.id !== itemId);
            } else if (payload.type === 'insert') {
              const exists = updated.some((item: any) => item._id === itemId || item.id === itemId);
              if (!exists) {
                updated = [normalizedItem, ...updated];
              }
            } else {
              updated = updated.map((item: any) =>
                item._id === itemId || item.id === itemId ? { ...item, ...normalizedItem } : item
              );
            }
            return { ...oldData, items: updated };
          }
        );

        if (category === 'invoice') {
          queryClient.setQueriesData<any>(
            { queryKey: ['invoices'] },
            (old: any) => {
              if (!Array.isArray(old)) return old;
              if (payload.type === 'delete') {
                return old.filter((item: any) => (item._id || item.id) !== itemId);
              } else if (payload.type === 'insert') {
                const exists = old.some((item: any) => (item._id || item.id) === itemId);
                return exists ? old : [normalizedItem, ...old];
              } else {
                return old.map((item: any) =>
                  (item._id || item.id) === itemId ? { ...item, ...normalizedItem } : item
                );
              }
            }
          );
        } else if (category === 'payment') {
          queryClient.setQueriesData<any>(
            { queryKey: ['payments'] },
            (old: any) => {
              if (!Array.isArray(old)) return old;
              if (payload.type === 'delete') {
                return old.filter((item: any) => (item._id || item.id) !== itemId);
              } else if (payload.type === 'insert') {
                const exists = old.some((item: any) => (item._id || item.id) === itemId);
                return exists ? old : [normalizedItem, ...old];
              } else {
                return old.map((item: any) =>
                  (item._id || item.id) === itemId ? { ...item, ...normalizedItem } : item
                );
              }
            }
          );
        }
      }

      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(() => {
        queryClient.invalidateQueries({ refetchType: 'active' });
        queryClient.invalidateQueries({ queryKey: ['invoices'] });
        queryClient.invalidateQueries({ queryKey: ['payments'] });
      }, 150);
    };
    window.addEventListener('clientify_db_change', handleDbChange);
    return () => {
      window.removeEventListener('clientify_db_change', handleDbChange);
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
    };
  }, []);

  const location = useLocation();
  
  const handleReconnect = useCallback(() => {
    if (token) api.get('/auth/me').catch(() => {});
  }, [token]);
  const isOnline = useOffline(handleReconnect);

  useEffect(() => {
    if (!hasCheckedAuth) return;
    if (isAuthenticated) {
      if (location.pathname === '/' || location.pathname === '/login' || location.pathname === '/signup') {
        navigate('/dashboard', { replace: true });
      }
    } else {
      if (location.pathname !== '/' && location.pathname !== '/login' && location.pathname !== '/signup') {
        navigate('/', { replace: true });
      }
    }
  }, [isAuthenticated, hasCheckedAuth, location.pathname, navigate]);

  if (!hasCheckedAuth) return <Loader />;

  return (
    <>
      <Toaster position="top-right" richColors />
      <OfflineBanner isOnline={isOnline} />
      <React.Suspense fallback={<Loader />}>
        <Routes>
          <Route path="/" element={<><Navbar onLoginClick={() => navigate('/login')} onHomeClick={() => navigate('/')} /><Home onGetStarted={(targetPath) => navigate(isAuthenticated ? `/${targetPath || 'dashboard'}` : '/login')} /></>} />
          <Route path="/login" element={<Login onSwitch={() => navigate('/signup')} onBackToHome={() => navigate('/')} />} />
          <Route path="/signup" element={<Signup onSwitch={() => navigate('/login')} onBackToHome={() => navigate('/')} />} />
          <Route path="/:view" element={
            <>
              <Dashboard />
            </>
          } />
        </Routes>
      </React.Suspense>
      {isLoading && <Loader />}
    </>
  );
};

const App: React.FC = () => (
  <PersistQueryClientProvider
    client={queryClient}
    persistOptions={{
      persister: localStoragePersister,
      maxAge: 1000 * 60 * 60 * 24 * 7, // 7 days
    }}
  >
    <BrowserRouter>
      <AuthProvider>
        <SocketProvider>
          <AppContent />
        </SocketProvider>
      </AuthProvider>
    </BrowserRouter>
  </PersistQueryClientProvider>
);

export default App;