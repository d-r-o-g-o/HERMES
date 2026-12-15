import React, { useState } from 'react';
import {
  Lock,
  ShieldCheck,
  KeyRound,
  Download,
  AlertCircle,
  Network,
  Gauge,
  Fingerprint,
  ArrowRight,
} from 'lucide-react';
import { apiFetch, ApiError, setCsrfToken } from '../api/client';
import type { User } from '../types';
import { PasswordInput } from './PasswordInput';
import { BrandMark } from './ui';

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
    body: 'Reachable only from approved internal subnets. Nothing is exposed to the internet.',
  },
  {
    Icon: Gauge,
    title: 'Multi-GB, resumable transfers',
    body: 'Large artifacts upload in chunks and pick up exactly where a dropped connection left off.',
  },
  {
    Icon: Fingerprint,
    title: 'Integrity you can verify',
    body: 'Every file carries a SHA-256 checksum, with full version history and audit trails.',
  },
];

const inputCls =
  'w-full h-11 px-3.5 rounded-lg bg-white/[0.04] border border-white/[0.09] text-[15px] text-slate-50 placeholder-slate-500 ' +
  'transition-colors hover:border-white/[0.16] focus:outline-none focus:border-indigo-400 focus:bg-white/[0.06] focus:ring-4 focus:ring-indigo-500/15';

const labelCls = 'block text-[13px] font-medium text-slate-300 mb-1.5';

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

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await apiFetch<{ csrf_token: string }>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier, password }),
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

  return (
    <div className="min-h-screen grid lg:grid-cols-[1.05fr_1fr]">
      {/* Brand panel */}
      <aside className="relative hidden lg:flex flex-col justify-between p-12 xl:p-16 overflow-hidden border-r border-white/[0.06]">
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              'radial-gradient(700px 480px at 15% 10%, rgba(99,102,241,0.28), transparent 60%),' +
              'radial-gradient(600px 460px at 90% 85%, rgba(139,92,246,0.18), transparent 60%)',
          }}
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 opacity-[0.35] pointer-events-none"
          style={{
            backgroundImage:
              'linear-gradient(rgba(255,255,255,0.045) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.045) 1px, transparent 1px)',
            backgroundSize: '44px 44px',
            maskImage: 'radial-gradient(ellipse at 30% 30%, black 20%, transparent 75%)',
            WebkitMaskImage: 'radial-gradient(ellipse at 30% 30%, black 20%, transparent 75%)',
          }}
        />

        <div className="relative flex items-center gap-3">
          <BrandMark size="lg" />
          <span className="text-[22px] font-semibold tracking-[0.14em] text-white">HERMES</span>
        </div>

        <div className="relative max-w-lg">
          <h1 className="text-[42px] xl:text-5xl font-semibold leading-[1.08] text-white">
            Move big files across your network,{' '}
            <span className="bg-gradient-to-r from-indigo-300 to-violet-300 bg-clip-text text-transparent">
              privately.
            </span>
          </h1>
          <p className="mt-5 text-[17px] leading-relaxed text-slate-400">
            A secure vault for builds, images and research artifacts, hosted inside your own network.
          </p>

          <ul className="mt-10 space-y-6">
            {FEATURES.map(({ Icon, title, body }) => (
              <li key={title} className="flex gap-4">
                <div className="mt-0.5 w-10 h-10 shrink-0 rounded-xl bg-white/[0.05] ring-1 ring-inset ring-white/10 flex items-center justify-center">
                  <Icon className="w-5 h-5 text-indigo-300" />
                </div>
                <div>
                  <div className="text-[15.5px] font-medium text-slate-100">{title}</div>
                  <div className="text-[14px] leading-relaxed text-slate-400">{body}</div>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <div className="relative flex items-center gap-2 text-[13px] text-slate-500">
          <ShieldCheck className="w-4 h-4 text-emerald-400" />
          <span>Internal network only · No external services · Fully self-hosted</span>
        </div>
      </aside>

      {/* Form panel */}
      <main className="flex items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-[420px]">
          <div className="lg:hidden flex items-center gap-3 mb-10">
            <BrandMark />
            <span className="text-xl font-semibold tracking-[0.14em] text-white">HERMES</span>
          </div>

          <div className="mb-8">
            <h2 className="text-[28px] font-semibold text-white">
              {mode === 'login' ? 'Welcome back' : 'Set a new password'}
            </h2>
            <p className="mt-2 text-[15px] text-slate-400">
              {mode === 'login' ? (
                'Sign in to access your drive.'
              ) : (
                <>
                  Signed in as <strong className="text-slate-200">{currentUser?.username}</strong>. An
                  administrator requires a new personal password before you continue.
                </>
              )}
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="mb-5 p-3.5 rounded-lg bg-rose-500/10 border border-rose-400/25 text-rose-200 text-[14px] flex items-start gap-2.5"
            >
              <AlertCircle className="w-[18px] h-[18px] text-rose-300 shrink-0 mt-px" />
              <span>{error}</span>
            </div>
          )}

          {mode === 'login' ? (
            <form onSubmit={handleLogin} className="space-y-5">
              <div>
                <label className={labelCls}>Username or email</label>
                <input
                  type="text"
                  autoFocus
                  required
                  autoComplete="username"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="admin"
                  className={inputCls}
                />
              </div>

              <div>
                <label className={labelCls}>Password</label>
                <PasswordInput
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className={inputCls}
                />
              </div>

              <button type="submit" disabled={loading} className="btn-primary w-full !h-11 !text-[15px] mt-2">
                <Lock className="w-4 h-4" />
                <span>{loading ? 'Signing in…' : 'Sign in'}</span>
                {!loading && <ArrowRight className="w-4 h-4 ml-0.5" />}
              </button>
            </form>
          ) : (
            <form onSubmit={handleForceChange} className="space-y-5">
              <div>
                <label className={labelCls}>Current or temporary password</label>
                <PasswordInput
                  required
                  autoFocus
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className={inputCls}
                />
              </div>

              <div>
                <label className={labelCls}>New password</label>
                <PasswordInput
                  required
                  minLength={10}
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="At least 10 characters"
                  className={inputCls}
                />
              </div>

              <div>
                <label className={labelCls}>Confirm new password</label>
                <PasswordInput
                  required
                  minLength={10}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className={inputCls}
                />
              </div>

              <div className="flex gap-2.5 pt-1">
                {onLogout && (
                  <button type="button" onClick={onLogout} className="btn-secondary !h-11">
                    Sign out
                  </button>
                )}
                <button type="submit" disabled={loading} className="btn-primary flex-1 !h-11 !text-[15px]">
                  <KeyRound className="w-4 h-4" />
                  <span>{loading ? 'Updating…' : 'Update password'}</span>
                </button>
              </div>
            </form>
          )}

          <div className="mt-10 pt-6 border-t border-white/[0.07] flex items-center justify-between text-[13px] text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-emerald-400/80" />
              Encrypted · Internal only
            </span>
            <a
              href="/ca.crt"
              className="inline-flex items-center gap-1.5 text-slate-400 hover:text-indigo-300 transition-colors"
              title="Download the HERMES Root CA certificate to trust HTTPS in your browser"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Root CA certificate</span>
            </a>
          </div>
        </div>
      </main>
    </div>
  );
};
