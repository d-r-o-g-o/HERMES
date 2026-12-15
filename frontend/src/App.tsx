import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch, ApiError, setCsrfToken } from './api/client';
import { AuthScreen } from './components/AuthScreen';
import { FeedbackProvider } from './components/Feedback';
import { PublicLinkPage } from './components/PublicLinkPage';
import { BrandMark } from './components/ui';
import { Workspace } from './components/Workspace';
import type { MeResponse } from './types';

export const App: React.FC = () => {
  const [head, token] = window.location.pathname.split('/').filter(Boolean);
  return <FeedbackProvider>{head === 's' && token ? <PublicLinkPage token={token} /> : <Session />}</FeedbackProvider>;
};

const LAST_USER_KEY = 'hermes.lastUser';

/** Drops the current address, which may name a folder, search or admin page of whoever used it last. */
const resetAddress = () => window.history.replaceState(null, '', '/files');

/**
 * Starts at My Files when this tab's account changed since its last sign-in. The same person signing
 * back in after an expired session, or opening a link in a fresh tab, keeps the address.
 * Kept per tab in sessionStorage so it also holds across a reload of the sign-in page.
 */
function startFreshForNewUser(userId: string) {
  try {
    const last = window.sessionStorage.getItem(LAST_USER_KEY);
    if (last && last !== userId) resetAddress();
    window.sessionStorage.setItem(LAST_USER_KEY, userId);
  } catch {
    // Storage can be unavailable (private mode); signing out still resets the address.
  }
}

const Session: React.FC = () => {
  const [booting, setBooting] = useState(true);
  const [me, setMe] = useState<MeResponse | null>(null);

  const signOutLocally = useCallback(() => {
    setMe(null);
    setCsrfToken('');
  }, []);

  const refreshSession = useCallback(async () => {
    try {
      const res = await apiFetch<MeResponse>('/api/v1/auth/me');
      setCsrfToken(res.csrf_token || '');
      startFreshForNewUser(res.user.id);
      setMe(res);
    } catch (err) {
      // A dropped connection must not sign the user out mid-transfer; only the server can.
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) signOutLocally();
    } finally {
      setBooting(false);
    }
  }, [signOutLocally]);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const logout = useCallback(async () => {
    await apiFetch('/api/v1/auth/logout', { method: 'POST' }).catch(() => undefined);
    resetAddress();
    signOutLocally();
  }, [signOutLocally]);

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center" role="status" aria-label="Connecting to HERMES">
        <BrandMark size={40} className="animate-pulse" />
      </div>
    );
  }
  if (!me) return <AuthScreen mode="login" onAuthenticated={refreshSession} />;
  if (me.user.must_change_password) {
    return (
      <AuthScreen mode="force_change_password" currentUser={me.user} onAuthenticated={refreshSession} onLogout={logout} />
    );
  }
  return <Workspace key={me.user.id} me={me} refreshSession={refreshSession} onLogout={logout} />;
};
