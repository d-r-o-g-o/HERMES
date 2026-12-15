import React, { useEffect, useState } from 'react';
import { KeyRound, Plus, Copy, Check, Trash2, Terminal } from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import type { PersonalAccessToken } from '../types';
import { copyToClipboard, formatDateTime } from '../utils/format';

export const TokensView: React.FC = () => {
  const [tokens, setTokens] = useState<PersonalAccessToken[]>([]);
  const [name, setName] = useState('');
  const [days, setDays] = useState('90');
  const [newPlainToken, setNewPlainToken] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  const loadTokens = async () => {
    try {
      const res = await apiFetch<{ tokens: PersonalAccessToken[] }>('/api/v1/auth/tokens');
      setTokens(res.tokens || []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load tokens');
    }
  };

  useEffect(() => {
    void loadTokens();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const res = await apiFetch<PersonalAccessToken>('/api/v1/auth/tokens', {
        method: 'POST',
        body: JSON.stringify({
          name,
          scopes: ['read', 'write'],
          expires_in_days: days ? Number(days) : undefined,
        }),
      });
      setName('');
      setNewPlainToken(res.token || '');
      await loadTokens();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create token');
    }
  };

  const handleRevoke = async (id: string) => {
    await apiFetch(`/api/v1/auth/tokens/${id}`, { method: 'DELETE' });
    await loadTokens();
  };

  const origin = window.location.origin;
  const sampleToken = newPlainToken || 'hrm_pat_<YOUR_TOKEN>';

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-white flex items-center gap-2">
          <KeyRound className="w-5 h-5 text-indigo-400" />
          <span>CLI & Automation Personal Access Tokens</span>
        </h2>
        <p className="text-xs text-slate-400 mt-1">
          Stream multi-GB builds, ISOs, or artifacts directly from internal Linux/Windows terminals using{' '}
          <code className="text-indigo-300">curl</code> (still strictly subject to internal LAN/VPN CIDR guards).
        </p>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-800 text-rose-200 text-xs">{error}</div>
      )}

      {newPlainToken && (
        <div className="p-4 rounded-xl bg-emerald-950/50 border border-emerald-700/70 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-emerald-300">
              Copy your new token now — it will never be shown again:
            </span>
            <button
              onClick={async () => {
                await copyToClipboard(newPlainToken);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              }}
              className="px-3 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-xs inline-flex items-center gap-1.5"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied' : 'Copy Token'}</span>
            </button>
          </div>
          <code className="block p-2.5 rounded-lg bg-slate-950 font-mono text-xs text-emerald-200 break-all">
            {newPlainToken}
          </code>
        </div>
      )}

      <form onSubmit={handleCreate} className="p-4 rounded-xl bg-slate-900 border border-slate-800 flex flex-wrap gap-3 items-end">
        <div className="flex-1 min-w-[220px]">
          <label className="block text-xs text-slate-400 mb-1">Token Label</label>
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Build Server / Workstation CLI"
            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm text-slate-100"
          />
        </div>
        <div className="w-36">
          <label className="block text-xs text-slate-400 mb-1">Expires (Days)</label>
          <input
            type="number"
            min={1}
            value={days}
            onChange={(e) => setDays(e.target.value)}
            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm text-slate-100"
          />
        </div>
        <button
          type="submit"
          className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium inline-flex items-center gap-1.5"
        >
          <Plus className="w-4 h-4" />
          <span>Generate Token</span>
        </button>
      </form>

      {/* Ready-to-use curl cheat sheet */}
      <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 space-y-2.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-300">
          <Terminal className="w-4 h-4 text-indigo-400" />
          <span>One-Liner Terminal Transfer Examples</span>
        </div>
        <pre className="p-3 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-slate-300 overflow-x-auto">
{`# Stream upload any large file directly to your personal root:
curl -k -T artifact.tar.gz \\
  -H "Authorization: Bearer ${sampleToken}" \\
  "${origin}/api/v1/uploads/direct?filename=artifact.tar.gz"

# Resumable download with original filename:
curl -k -L -O -J -C - \\
  -H "Authorization: Bearer ${sampleToken}" \\
  "${origin}/api/v1/files/<FILE_UUID>/download"`}
        </pre>
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-900 overflow-hidden">
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-950/70 text-slate-400 border-b border-slate-800">
            <tr>
              <th className="px-4 py-3">Name</th>
              <th className="px-4 py-3">Prefix</th>
              <th className="px-4 py-3">Last Used</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {tokens.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                  No personal access tokens created yet.
                </td>
              </tr>
            ) : (
              tokens.map((t) => (
                <tr key={t.id}>
                  <td className="px-4 py-3 font-medium text-slate-100">{t.name}</td>
                  <td className="px-4 py-3 font-mono text-slate-400">{t.token_prefix}…</td>
                  <td className="px-4 py-3 text-slate-400">
                    {t.last_used_at ? `${formatDateTime(t.last_used_at)} (${t.last_used_ip || ''})` : 'Never'}
                  </td>
                  <td className="px-4 py-3">
                    {t.revoked_at ? (
                      <span className="px-2 py-0.5 rounded bg-rose-950 text-rose-300">Revoked</span>
                    ) : (
                      <span className="px-2 py-0.5 rounded bg-emerald-950 text-emerald-300">Active</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {!t.revoked_at && (
                      <button
                        onClick={() => handleRevoke(t.id)}
                        className="p-1.5 rounded-lg hover:bg-rose-950/60 text-slate-400 hover:text-rose-400"
                        title="Revoke token"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
