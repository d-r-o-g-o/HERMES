import React, { useRef, useState } from 'react';
import {
  Lock,
  ShieldCheck,
  KeyRound,
  Download,
  Network,
  Gauge,
  Fingerprint,
  ArrowRight,
  User as UserIcon,
} from 'lucide-react';
import { apiFetch, ApiError, setCsrfToken } from '../api/client';
import { useInteractiveSmoke } from '../hooks/useInteractiveSmoke';
import type { User } from '../types';
import { PasswordInput } from './PasswordInput';
import { Alert, BrandMark, Spinner } from './ui';

interface AuthScreenProps {
  mode: 'login' | 'force_change_password';
  currentUser?: User | null;
  onAuthenticated: () => Promise<void>;
  onLogout?: () => Promise<void>;
}

const FEATURES = [
  {
    Icon: Network,
    title: 'Network-gated access',
    body: 'Reachable exclusively from approved internal subnets. Zero public internet exposure.',
  },
  {
    Icon: Gauge,
    title: 'Multi-GB, resumable transfers',
    body: 'Chunked uploads with auto-resume capability for large datasets and builds.',
  },
  {
    Icon: Fingerprint,
    title: 'Integrity you can verify',
    body: 'SHA-256 checksums, immutability checks, full version history, and audit trails.',
  },
];

const inputCls = 'input !h-[42px] !pl-9 !bg-[#0D1217]';

const Field: React.FC<{ label: string; Icon: typeof Lock; children: React.ReactNode }> = ({ label, Icon, children }) => (
  <label className="block">
    <span className="field-label">{label}</span>
    <span className="relative block">
      {children}
      <Icon aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-mute" />
    </span>
  </label>
);

const GRID_LINE = 'rgba(45, 139, 139, 0.07) 1px, transparent 1px';
const GRID_FADE = 'linear-gradient(to right, rgba(0,0,0,0.95) 0%, rgba(0,0,0,0.45) 42%, transparent 62%)';

export const AuthScreen: React.FC<AuthScreenProps> = ({
  mode,
  currentUser,
  onAuthenticated,
  onLogout,
}) => {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const pageRef = useRef<HTMLDivElement>(null);
  const primarySmokeRef = useRef<HTMLDivElement>(null);
  const secondarySmokeRef = useRef<HTMLDivElement>(null);
  useInteractiveSmoke(pageRef, primarySmokeRef, secondarySmokeRef);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!identifier.trim() || !password) {
      setError('Please enter both your username and password.');
      return;
    }
    setError('');
    setLoading(true);
    try {
      const res = await apiFetch<{ csrf_token: string }>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier: identifier.trim(), password }),
      });
      setCsrfToken(res.csrf_token);
      await onAuthenticated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in');
    } finally {
      setLoading(false);
    }
  };

  const handleForceChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match');
      return;
    }
    if (newPassword.length < 10) {
      setError('New password must be at least 10 characters');
      return;
    }
    setLoading(true);
    try {
      await apiFetch('/api/v1/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
        }),
      });
      await onAuthenticated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update password');
    } finally {
      setLoading(false);
    }
  };

  const invalid = error ? true : undefined;

  return (
    <div
      ref={pageRef}
      className="relative min-h-screen overflow-hidden bg-[#0B1015] flex flex-col lg:grid lg:grid-cols-[52fr_48fr] lg:grid-rows-[auto_1fr_auto]"
    >
      {/* Backdrop: a grid that fades before the centre */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div
          className="absolute inset-0"
          style={{
            backgroundImage: `linear-gradient(to right, ${GRID_LINE}), linear-gradient(to bottom, ${GRID_LINE})`,
            backgroundSize: '48px 48px',
            WebkitMaskImage: GRID_FADE,
            maskImage: GRID_FADE,
          }}
        />
      </div>

      <header className="relative flex items-center gap-4 px-6 pt-6 sm:px-12 lg:px-16 lg:pt-12">
        <span className="w-12 h-12 shrink-0 rounded-xl border border-brand/40 bg-[#121A22]/90 flex items-center justify-center shadow-[0_0_36px_rgba(45,139,139,0.32)]">
          <BrandMark size={34} />
        </span>
        <div className="min-w-0">
          <div className="text-[18px] leading-6 font-bold tracking-[0.18em] text-ink">HERMES</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 font-mono text-2xs tracking-wider text-brand-hover">
            <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-ok shadow-[0_0_8px_#2EA043]" />
            <span>NETWORK SECURE</span>
            <span aria-hidden="true" className="text-ink-mute">•</span>
            <span className="text-[#8B9BB0] break-all">{window.location.hostname}</span>
          </div>
        </div>
      </header>

      {/* Comes before the highlights so small screens reach the form without scrolling */}
      <main className="relative flex items-center justify-center px-6 py-8 lg:px-12 lg:col-start-2 lg:row-start-1 lg:row-span-3">
        <div className="relative w-full max-w-[410px]">
          {/* Fog sits behind the card only and drifts a little with the cursor */}
          <div
            ref={primarySmokeRef}
            data-smoke="primary"
            aria-hidden="true"
            className="pointer-events-none absolute -inset-[130px] rounded-full blur-[40px] will-change-transform"
            style={{
              background:
                'radial-gradient(closest-side, rgba(45,139,139,0.50) 0%, rgba(45,139,139,0.34) 45%, rgba(45,139,139,0.10) 78%, rgba(45,139,139,0) 100%)',
            }}
          />
          <div
            ref={secondarySmokeRef}
            data-smoke="secondary"
            aria-hidden="true"
            className="pointer-events-none absolute -inset-x-[90px] -top-[40px] -bottom-[130px] rounded-full blur-[48px] will-change-transform"
            style={{
              background:
                'radial-gradient(closest-side, rgba(54,163,163,0.26) 0%, rgba(54,163,163,0.14) 55%, rgba(54,163,163,0) 100%)',
            }}
          />
          <div className="relative w-full px-6 py-7 sm:px-8 sm:py-9 rounded-xl border border-[#25303D] bg-[#131920]/[0.88] backdrop-blur-lg shadow-[0_24px_48px_rgba(0,0,0,0.45)]">
            <h2 className="text-[22px] leading-7 font-semibold tracking-[-0.01em] text-ink">
              {mode === 'login' ? 'Welcome back' : 'Set a new password'}
            </h2>
            <p className="mt-1 mb-6 text-sm text-[#8B9BB0]">
              {mode === 'login' ? (
                'Sign in to access your internal drive.'
              ) : (
                <>
                  Signed in as <strong className="text-ink">{currentUser?.username}</strong>. An administrator requires a
                  new personal password before you continue.
                </>
              )}
            </p>

            {mode === 'login' ? (
              <form key="login" onSubmit={handleLogin} className="space-y-4" noValidate>
                <Field label="Username or corporate email" Icon={UserIcon}>
                  <input
                    type="text"
                    autoFocus
                    required
                    autoComplete="username"
                    placeholder="Enter your username"
                    aria-invalid={invalid}
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    className={inputCls}
                  />
                </Field>
                <Field label="Password" Icon={Lock}>
                  <PasswordInput
                    required
                    autoComplete="current-password"
                    placeholder="Enter your password"
                    aria-invalid={invalid}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={inputCls}
                  />
                </Field>
                {error && <Alert>{error}</Alert>}
                <button type="submit" disabled={loading} className="btn-primary w-full !mt-6 !h-[42px] !font-semibold">
                  {loading ? <Spinner /> : <Lock className="w-4 h-4" />}
                  <span>{loading ? 'Signing in…' : 'Sign In'}</span>
                  {!loading && <ArrowRight className="w-4 h-4" />}
                </button>
              </form>
            ) : (
              <form key="change" onSubmit={handleForceChange} className="space-y-4">
                <Field label="Current or temporary password" Icon={Lock}>
                  <PasswordInput
                    required
                    autoFocus
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className={inputCls}
                  />
                </Field>
                <Field label="New password (at least 10 characters)" Icon={KeyRound}>
                  <PasswordInput
                    required
                    minLength={10}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className={inputCls}
                  />
                </Field>
                <Field label="Confirm new password" Icon={KeyRound}>
                  <PasswordInput
                    required
                    minLength={10}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className={inputCls}
                  />
                </Field>
                {error && <Alert>{error}</Alert>}
                <div className="flex gap-2">
                  {onLogout && (
                    <button type="button" onClick={onLogout} className="btn-secondary !h-[42px]">
                      Sign out
                    </button>
                  )}
                  <button type="submit" disabled={loading} className="btn-primary flex-1 !h-[42px]">
                    {loading ? <Spinner /> : <KeyRound className="w-4 h-4" />}
                    <span>{loading ? 'Updating…' : 'Update password'}</span>
                  </button>
                </div>
              </form>
            )}

            <div className="mt-6 pt-4 border-t border-[#222B35] flex flex-wrap items-center justify-between gap-2 text-2xs">
              <span className="inline-flex items-center gap-1.5 text-ok">
                <ShieldCheck className="w-3.5 h-3.5" />
                Encrypted • Internal only
              </span>
              <a
                href="/ca.crt"
                className="inline-flex items-center gap-1.5 font-medium text-brand-hover hover:text-[#4CC2C2] hover:underline"
                title="Download the HERMES Root CA certificate to trust HTTPS in your browser"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Root CA certificate</span>
              </a>
            </div>
          </div>
        </div>
      </main>

      <section className="relative w-full max-w-[458px] mx-auto px-6 py-4 lg:max-w-none lg:mx-0 lg:px-16 lg:py-5 lg:col-start-1 lg:row-start-2 flex flex-col justify-center">
        <div className="lg:max-w-[490px]">
          <h1 className="text-[24px] leading-[30px] lg:text-[40px] lg:leading-[48px] font-semibold tracking-[-0.02em] text-ink">
            Move big files across your network, <span className="text-brand-hover">privately.</span>
          </h1>
          <p className="mt-3 lg:mt-4 text-base lg:text-[15px] lg:leading-6 text-ink-sub">
            An enterprise-grade secure vault for builds, large artifacts, images, and research data, hosted entirely
            within your internal network.
          </p>
          <ul className="mt-6 lg:mt-8 space-y-3">
            {FEATURES.map(({ Icon, title, body }) => (
              <li
                key={title}
                className="flex items-start gap-3.5 px-4 py-3.5 rounded-lg border border-[#222B35] bg-[#131920]/[0.85] backdrop-blur-sm transition-colors duration-200 hover:border-brand/40"
              >
                <span className="w-9 h-9 shrink-0 rounded-md border border-[#283442] bg-[#19222C] flex items-center justify-center">
                  <Icon className="w-4 h-4 text-brand-hover" />
                </span>
                <div>
                  <div className="text-sm font-semibold text-ink">{title}</div>
                  <div className="mt-0.5 text-xs text-[#8B9BB0]">{body}</div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <footer className="relative w-full max-w-[458px] mx-auto px-6 pt-2 pb-8 lg:max-w-none lg:mx-0 lg:px-16 lg:pb-12 lg:col-start-1 lg:row-start-3 flex items-center gap-2 text-xs text-ink-mute">
        <ShieldCheck className="w-4 h-4 shrink-0 text-ok" />
        <span>Internal network only • No external services • Fully self-hosted</span>
      </footer>
    </div>
  );
};
