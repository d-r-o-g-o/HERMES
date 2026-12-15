import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { Modal } from './ui';

interface ConfirmOptions {
  title: string;
  body: React.ReactNode;
  confirmLabel: string;
  danger?: boolean;
}

interface PromptOptions {
  title: string;
  label: string;
  initial?: string;
  confirmLabel: string;
  type?: 'text' | 'number';
  min?: number;
}

interface Feedback {
  toast: (message: string) => void;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  prompt: (options: PromptOptions) => Promise<string | null>;
}

const FeedbackContext = createContext<Feedback | null>(null);

export function useFeedback(): Feedback {
  const ctx = useContext(FeedbackContext);
  if (!ctx) throw new Error('useFeedback must be used inside FeedbackProvider');
  return ctx;
}

type Dialog =
  | { kind: 'confirm'; options: ConfirmOptions; resolve: (ok: boolean) => void }
  | { kind: 'prompt'; options: PromptOptions; resolve: (value: string | null) => void };

/** Toasts plus promise-based confirm/prompt dialogs, replacing window.confirm and window.prompt. */
export const FeedbackProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [message, setMessage] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const timer = useRef<number>();

  const toast = useCallback((msg: string) => {
    setMessage(msg);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setMessage(''), 3500);
  }, []);

  const value = useMemo<Feedback>(
    () => ({
      toast,
      confirm: (options) => new Promise((resolve) => setDialog({ kind: 'confirm', options, resolve })),
      prompt: (options) => new Promise((resolve) => setDialog({ kind: 'prompt', options, resolve })),
    }),
    [toast]
  );

  return (
    <FeedbackContext.Provider value={value}>
      {children}
      {dialog?.kind === 'confirm' && (
        <ConfirmDialog
          {...dialog.options}
          onDone={(ok) => {
            setDialog(null);
            dialog.resolve(ok);
          }}
        />
      )}
      {dialog?.kind === 'prompt' && (
        <PromptDialog
          {...dialog.options}
          onDone={(v) => {
            setDialog(null);
            dialog.resolve(v);
          }}
        />
      )}
      <div aria-live="polite" className="fixed top-[76px] right-4 z-[110] pointer-events-none">
        {message && (
          <div className="max-w-sm px-4 py-2.5 rounded-lg bg-elevated border border-line shadow-overlay text-sm text-ink break-words">
            {message}
          </div>
        )}
      </div>
    </FeedbackContext.Provider>
  );
};

const ConfirmDialog: React.FC<ConfirmOptions & { onDone: (ok: boolean) => void }> = ({
  title,
  body,
  confirmLabel,
  danger,
  onDone,
}) => (
  <Modal
    title={title}
    width={420}
    onClose={() => onDone(false)}
    footer={
      <>
        <button type="button" autoFocus className="btn-secondary" onClick={() => onDone(false)}>
          Cancel
        </button>
        <button type="button" className={danger ? 'btn-danger' : 'btn-primary'} onClick={() => onDone(true)}>
          {confirmLabel}
        </button>
      </>
    }
  >
    <div className="text-sm text-ink-sub break-words">{body}</div>
  </Modal>
);

const PromptDialog: React.FC<PromptOptions & { onDone: (value: string | null) => void }> = ({
  title,
  label,
  initial = '',
  confirmLabel,
  type = 'text',
  min,
  onDone,
}) => {
  const [value, setValue] = useState(initial);
  return (
    <Modal title={title} width={420} onClose={() => onDone(null)}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) onDone(value.trim());
        }}
      >
        <label className="block">
          <span className="field-label">{label}</span>
          <input
            autoFocus
            required
            type={type}
            min={min}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onFocus={(e) => {
              // Select the name but not the extension, so renaming keeps the file type.
              const dot = type === 'text' ? value.lastIndexOf('.') : -1;
              if (dot > 0) e.target.setSelectionRange(0, dot);
              else e.target.select();
            }}
            className="input"
          />
        </label>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={() => onDone(null)}>
            Cancel
          </button>
          <button type="submit" disabled={!value.trim()} className="btn-primary">
            {confirmLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
};
