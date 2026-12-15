import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, KeyRound, Plus, Terminal } from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import type { PersonalAccessToken } from '../types';
import { formatDate, formatDateTime, formatRelative } from '../utils/format';
import { CustomSelect } from './CustomSelect';
import { DataTable } from './DataTable';
import { useFeedback } from './Feedback';
import { Alert, CopyButton, PageHeader, Pill, Spinner } from './ui';

type TokenState = 'active' | 'expiring' | 'expired' | 'revoked';

function tokenState(t: PersonalAccessToken): TokenState {
  if (t.revoked_at) return 'revoked';
  if (!t.expires_at) return 'active';
  const left = new Date(t.expires_at).getTime() - Date.now();
  return left <= 0 ? 'expired' : left < 7 * 86400000 ? 'expiring' : 'active';
}

const STATE_PILL: Record<TokenState, React.ReactNode> = {
  active: <Pill tone="ok">Active</Pill>,
  expiring: <Pill tone="warn">Expiring Soon</Pill>,
  expired: <Pill>Expired</Pill>,
  revoked: <Pill tone="danger">Revoked</Pill>,
};

/** Colours comments, the command, flags and quoted strings in a shell snippet. */
function shellHighlight(code: string): React.ReactNode[] {
  return code.split('\n').map((line, i) => (
    <React.Fragment key={i}>
      {line.startsWith('#') ? (
        <span className="text-ink-mute">{line}</span>
      ) : (
        line.split(/("[^"]*"|'[^']*'|(?<=^|\s)--?[\w-]+|^curl\b|^export\b)/).map((part, j) => (
          <span
            key={j}
            className={
              /^["']/.test(part) ? 'text-ok' : /^-/.test(part) ? 'text-warn' : /^(curl|export)$/.test(part) ? 'text-brand-hover' : ''
            }
          >
            {part}
          </span>
        ))
      )}
      {'\n'}
    </React.Fragment>
  ));
}

export const DeveloperTokensView: React.FC<{ revision: number }> = ({ revision }) => {
  const { confirm, toast } = useFeedback();
  const [tokens, setTokens] = useState<PersonalAccessToken[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [expiry, setExpiry] = useState('90');
  const [customDays, setCustomDays] = useState('14');
  const [busy, setBusy] = useState(false);
  const [newToken, setNewToken] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ tokens: PersonalAccessToken[] }>('/api/v1/auth/tokens');
      setTokens(res.tokens || []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load tokens');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, revision]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    const days = expiry === 'never' ? undefined : Number(expiry === 'custom' ? customDays : expiry);
    try {
      const res = await apiFetch<PersonalAccessToken>('/api/v1/auth/tokens', {
        method: 'POST',
        body: JSON.stringify({ name, scopes: ['read', 'write'], expires_in_days: days }),
      });
      setName('');
      setNewToken(res.token || '');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create token');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (t: PersonalAccessToken) => {
    if (
      !(await confirm({
        title: 'Revoke this token?',
        body: (
          <>
            Scripts using <strong className="text-ink">{t.name}</strong>{' '}
            <code className="text-xs">({t.token_prefix}…)</code> will be rejected immediately. This cannot be undone.
          </>
        ),
        confirmLabel: 'Revoke Token',
        danger: true,
      }))
    )
      return;
    try {
      await apiFetch(`/api/v1/auth/tokens/${t.id}`, { method: 'DELETE' });
      toast(`Revoked “${t.name}”`);
      await load();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Failed to revoke token');
    }
  };

  const origin = window.location.origin;
  // --cacert rather than -k: skipping verification would hand the token to any host posing as HERMES.
  const snippet = `# Once per machine: get the HERMES Root CA from ${origin}/ca.crt
export HERMES_TOKEN='${newToken || 'hrm_pat_<YOUR_TOKEN>'}'

# Stream-upload any large file to your personal root
curl --cacert hermes-root-ca.crt -T artifact.tar.gz \\
  -H "Authorization: Bearer $HERMES_TOKEN" \\
  "${origin}/api/v1/uploads/direct?filename=artifact.tar.gz"

# Download; run again to resume after a dropped connection
curl --cacert hermes-root-ca.crt -L -C - -o artifact.tar.gz \\
  -H "Authorization: Bearer $HERMES_TOKEN" \\
  "${origin}/api/v1/files/<FILE_UUID>/download"`;

  return (
    <div className="p-4 md:p-6">
      <PageHeader
        title={
          <>
            <KeyRound className="w-5 h-5 text-brand shrink-0" />
            CLI & Automation Personal Access Tokens
          </>
        }
        subtitle="Stream multi-GB builds, ISOs, or artifacts directly from internal Linux/Windows terminals using curl (still strictly subject to internal LAN/VPN CIDR guards)."
      />

      {error && <Alert className="mb-5">{error}</Alert>}

      <form onSubmit={create} className="card p-5 mb-5 grid gap-4 items-end md:grid-cols-[1fr_auto_auto]">
        <label className="block">
          <span className="field-label">Token Label</span>
          <input
            required
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Build Server / Workstation CLI"
            className="input"
          />
        </label>
        <div>
          <span className="field-label">Expires (Days)</span>
          <div className="flex gap-2">
            <CustomSelect
              value={expiry}
              onChange={setExpiry}
              ariaLabel="Token expiry"
              className="w-[160px]"
              minMenuWidth={160}
              options={[
                { value: '30', label: '30 days' },
                { value: '90', label: '90 days' },
                { value: '365', label: '365 days' },
                { value: 'never', label: 'Never' },
                { value: 'custom', label: 'Custom…' },
              ]}
            />
            {expiry === 'custom' && (
              <input
                type="number"
                min={1}
                max={3650}
                required
                aria-label="Days until expiry"
                value={customDays}
                onChange={(e) => setCustomDays(e.target.value)}
                className="input !w-20"
              />
            )}
          </div>
        </div>
        <button type="submit" disabled={busy} className="btn-primary !h-[38px]">
          {busy ? <Spinner /> : <Plus className="w-4 h-4" />}
          Generate Token
        </button>
      </form>

      {newToken && (
        <div role="status" className="mb-5 p-4 rounded-lg bg-canvas border border-ok">
          <p className="mb-3 flex items-start gap-2 text-sm text-ink">
            <AlertTriangle className="w-4 h-4 mt-0.5 text-warn shrink-0" />
            Copy this token now. For security, it will not be shown again.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <code className="flex-1 min-w-[240px] text-sm text-ink break-all">{newToken}</code>
            <CopyButton text={newToken} label="Copy Token" className="btn-secondary" />
          </div>
        </div>
      )}

      <section className="card p-5 mb-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-ink flex items-center gap-2">
            <Terminal className="w-4 h-4 text-brand" />
            One-Liner Terminal Transfer Examples
          </h2>
          <CopyButton text={snippet} label="Copy Snippets" className="btn-secondary btn-sm" />
        </div>
        <pre
          tabIndex={0}
          className="p-4 rounded-md bg-canvas border border-line font-mono text-xs leading-5 text-ink overflow-x-auto"
        >
          {shellHighlight(snippet)}
        </pre>
      </section>

      <DataTable
        label="Personal access tokens"
        loading={loading}
        rows={tokens}
        rowKey={(t) => t.id}
        empty="No personal access tokens created yet."
        columns={[
          {
            key: 'name',
            header: 'Name',
            minWidth: 160,
            cell: (t) => <span className="font-semibold text-ink break-words">{t.name}</span>,
          },
          {
            key: 'prefix',
            header: 'Prefix',
            width: 180,
            drop: 1,
            cell: (t) => <code className="px-2 py-0.5 rounded bg-canvas border border-line text-xs">{t.token_prefix}…</code>,
          },
          {
            key: 'used',
            header: 'Last Used',
            width: 170,
            drop: 2,
            cell: (t) => (
              <span title={t.last_used_at ? formatDateTime(t.last_used_at) : undefined}>
                {formatRelative(t.last_used_at)}
                {t.last_used_ip && <span className="block font-mono text-2xs text-ink-mute">{t.last_used_ip}</span>}
              </span>
            ),
          },
          { key: 'expires', header: 'Expires', width: 130, drop: 3, cell: (t) => (t.expires_at ? formatDate(t.expires_at) : 'Never') },
          { key: 'status', header: 'Status', width: 140, drop: 4, cell: (t) => STATE_PILL[tokenState(t)] },
          {
            key: 'action',
            header: 'Action',
            width: 110,
            cell: (t) =>
              ['active', 'expiring'].includes(tokenState(t)) ? (
                <button type="button" onClick={() => revoke(t)} className="btn btn-sm text-danger hover:bg-danger/[0.12]">
                  Revoke
                </button>
              ) : (
                '—'
              ),
          },
        ]}
      />
    </div>
  );
};
