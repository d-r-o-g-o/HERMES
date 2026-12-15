import React from 'react';
import { PasswordInput } from './PasswordInput';

export interface LinkSettings {
  label: string;
  password: string;
  maxDownloads: string;
  expiresHours: string;
  requireAuth: boolean;
}

/** Link options shared by "create link" and "edit link". */
export const LinkFields: React.FC<{
  value: LinkSettings;
  onChange: (next: LinkSettings) => void;
  expiryLabel?: string;
  passwordField?: React.ReactNode;
}> = ({ value, onChange, expiryLabel = 'Expires after (hours)', passwordField }) => {
  const set = (patch: Partial<LinkSettings>) => onChange({ ...value, ...patch });
  return (
    <div className="grid sm:grid-cols-2 gap-3">
      <label className="block">
        <span className="field-label">Label</span>
        <input value={value.label} onChange={(e) => set({ label: e.target.value })} placeholder="e.g. QA Build" className="input" />
      </label>
      {passwordField || (
        <label className="block">
          <span className="field-label">Password (min 8 characters)</span>
          <PasswordInput
            value={value.password}
            minLength={8}
            autoComplete="new-password"
            onChange={(e) => set({ password: e.target.value })}
            placeholder="None"
          />
        </label>
      )}
      <label className="block">
        <span className="field-label">Max downloads</span>
        <input
          type="number"
          min={1}
          value={value.maxDownloads}
          onChange={(e) => set({ maxDownloads: e.target.value })}
          placeholder="Unlimited"
          className="input"
        />
      </label>
      <label className="block">
        <span className="field-label">{expiryLabel}</span>
        <input
          type="number"
          min={1}
          value={value.expiresHours}
          onChange={(e) => set({ expiresHours: e.target.value })}
          placeholder="Never"
          className="input"
        />
      </label>
      <label className="sm:col-span-2 flex items-center gap-2.5 text-sm text-ink cursor-pointer">
        <input
          type="checkbox"
          className="checkbox"
          checked={value.requireAuth}
          onChange={(e) => set({ requireAuth: e.target.checked })}
        />
        Require the recipient to sign in to HERMES
      </label>
    </div>
  );
};
