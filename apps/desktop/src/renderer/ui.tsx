import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useDialog, useStudio } from './lib';

// ---- icons (24px stroke icons, drawn for this app) ---------------------------------------------
const PATHS = {
  dreamer: 'M19.8 15.5A8.4 8.4 0 0 1 8.5 4.2 8.6 8.6 0 1 0 19.8 15.5zM17.5 3v5M15 5.5h5M21 9v3M19.5 10.5h3',
  sparkles: 'M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8zM19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z',
  image: 'M4 5h16v14H4zM4 15l4.5-4.5 4 4 2.5-2.5L20 17M15.5 9.5h.01',
  video: 'M3 6h12v12H3zM15 10l6-3.5v11L15 14',
  gallery: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  queue: 'M4 6h16M4 12h16M4 18h10',
  models: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5',
  devices: 'M7 3h10v18H7zM11 18h2',
  server: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
  settings: 'M12 9a3 3 0 100 6 3 3 0 000-6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z',
  close: 'M6 6l12 12M18 6L6 18',
  play: 'M7 4l13 8-13 8z',
  pause: 'M7 4h3v16H7zM14 4h3v16h-3z',
  stop: 'M6 6h12v12H6z',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  star: 'M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  folder: 'M3 6h6l2 2h10v11H3z',
  compare: 'M12 3v18M4 6h5v12H4zM15 6h5v12h-5z',
  upload: 'M12 20V9M7 14l5-5 5 5M5 4h14',
  refresh: 'M20 11a8 8 0 10-2.3 5.7M20 4v7h-7',
  undo: 'M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 010 11H11',
  left: 'M15 5l-7 7 7 7',
  right: 'M9 5l7 7-7 7',
  check: 'M5 12.5l4.5 4.5L19 7',
  alert: 'M12 3l9.5 17h-19zM12 10v4M12 17h.01',
  dice: 'M5 5h14v14H5zM9 9h.01M15 15h.01M15 9h.01M9 15h.01M12 12h.01',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  wand: 'M4 20L15 9M14 4v3M19 9h-3M17.5 5.5l-2 2M18 14v2M20 12h-2',
  extend: 'M4 6l7 6-7 6zM12 6l7 6-7 6zM21 5v14',
  clothes: 'M9 4l-5 3 2 4 2-1v10h8V10l2 1 2-4-5-3a3 3 0 01-6 0z',
  hanger: 'M12 8V7a2 2 0 112-2M12 8l-9 7.5a1 1 0 00.6 1.8h16.8a1 1 0 00.6-1.8z',
  expand: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7',
  fix: 'M5.6 13.1l7.5-7.5a3 3 0 014.2 0l1.1 1.1a3 3 0 010 4.2l-7.5 7.5a3 3 0 01-4.2 0l-1.1-1.1a3 3 0 010-4.2zM10 10h.01M14 14h.01M12 12h.01',
  sliders: 'M4 7h10M18 7h2M4 17h4M12 17h8M14 5v4M8 15v4',
  link: 'M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1',
  plus: 'M12 5v14M5 12h14',
  user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0',
  film: 'M4 4h16v16H4zM8 4v16M16 4v16M4 8h4M4 12h4M4 16h4M16 8h4M16 12h4M16 16h4',
} as const;
export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18, filled = false }: { name: IconName; size?: number; filled?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="icon"
      fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
      <path d={PATHS[name]} />
    </svg>
  );
}

// ---- controls -----------------------------------------------------------------------------------
type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; icon?: IconName; loading?: boolean; small?: boolean;
};
export function Button({ variant = 'secondary', icon, loading, small, children, className, disabled, ...rest }: BtnProps) {
  return (
    <button type="button" {...rest} disabled={disabled || loading}
      className={`btn btn-${variant}${small ? ' btn-sm' : ''}${className ? ` ${className}` : ''}`}>
      {loading ? <span className="spinner" aria-hidden="true" /> : icon ? <Icon name={icon} size={small ? 15 : 17} /> : null}
      {children ? <span>{children}</span> : null}
    </button>
  );
}

export function IconButton({ icon, label, active, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string; active?: boolean }) {
  return (
    <button type="button" {...rest} aria-label={label} title={label} className={`icon-btn${active ? ' active' : ''}`}>
      <Icon name={icon} filled={active && icon === 'star'} />
    </button>
  );
}

export function Chip({ selected, disabled, children, hint, onClick }:
{ selected?: boolean; disabled?: boolean; children: ReactNode; hint?: string; onClick?: () => void }) {
  return (
    <button type="button" className={`chip${selected ? ' selected' : ''}`} aria-pressed={!!selected} disabled={disabled}
      title={hint} onClick={onClick}>
      {children}{hint ? <small>{hint}</small> : null}
    </button>
  );
}

export function Segmented<T extends string>({ value, options, onChange }:
{ value: T; options: { value: T; label: string; icon?: IconName }[]; onChange: (v: T) => void }) {
  return (
    <div className="segmented" role="tablist">
      {options.map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={o.value === value}
          className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.icon ? <Icon name={o.icon} size={16} /> : null}{o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="toggle-row">
      <span><span className="label">{label}</span>{hint ? <span className="hint">{hint}</span> : null}</span>
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export function Section({ title, actions, children }: { title?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="section">
      {title || actions ? <header><h3>{title}</h3>{actions ? <div className="row">{actions}</div> : null}</header> : null}
      {children}
    </section>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={`card${className ? ` ${className}` : ''}`}>{children}</div>;
}

export function Progress({ value, tone = 'signal' }: { value: number | null; tone?: 'signal' | 'accent' }) {
  return (
    <div className={`progress ${tone}${value === null ? ' indeterminate' : ''}`} role="progressbar"
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={value === null ? undefined : Math.round(value * 100)}>
      <span style={value === null ? undefined : { width: `${Math.max(0, Math.min(1, value)) * 100}%` }} />
    </div>
  );
}

export function Empty({ icon, title, body, action }: { icon: IconName; title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name={icon} size={36} />
      <h3>{title}</h3>
      {body ? <p>{body}</p> : null}
      {action}
    </div>
  );
}

export function Banner({ tone = 'info', children, action }: { tone?: 'info' | 'warning' | 'danger'; children: ReactNode; action?: ReactNode }) {
  return (
    <div className={`banner ${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <Icon name={tone === 'info' ? 'sparkles' : 'alert'} size={16} />
      <div className="grow">{children}</div>
      {action}
    </div>
  );
}

export function Modal({ onClose, children, wide, label }: { onClose: () => void; children: ReactNode; wide?: boolean; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} ref={ref}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
        {children}
      </div>
    </div>
  );
}

/** Confirmation dialogs opened through confirmDialog(). */
export function Dialogs() {
  const { t } = useTranslation();
  const ask = useDialog((s) => s.ask);
  if (!ask) return null;
  const done = (ok: boolean) => { useDialog.setState({ ask: null }); ask.resolve(ok); };
  return (
    <Modal onClose={() => done(false)} label={ask.title}>
      <h2>{ask.title}</h2>
      {ask.body ? <p className="muted">{ask.body}</p> : null}
      <div className="row end">
        <Button variant="ghost" onClick={() => done(false)}>{t('common.cancel')}</Button>
        <Button variant={ask.danger ? 'danger' : 'primary'} autoFocus onClick={() => done(true)}>{ask.confirm}</Button>
      </div>
    </Modal>
  );
}

export function Toasts() {
  const toasts = useStudio((s) => s.toasts);
  const dismiss = useStudio((s) => s.dismiss);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((x) => x.action ? (
        <div key={x.id} className={`toast ${x.tone} with-action`} role="status">
          <span>{x.text}</span>
          <button type="button" className="toast-action" onClick={() => { dismiss(x.id); x.action!.run(); }}>{x.action.label}</button>
        </div>
      ) : (
        <button key={x.id} type="button" className={`toast ${x.tone}`} onClick={() => dismiss(x.id)}>{x.text}</button>
      ))}
    </div>
  );
}

export function Field({ label, error, hint, children }: { label?: string; error?: string | null; hint?: string; children: ReactNode }) {
  return (
    <label className={`field${error ? ' invalid' : ''}`}>
      {label ? <span className="label">{label}</span> : null}
      {children}
      {error ? <span className="error">{error}</span> : hint ? <span className="hint">{hint}</span> : null}
    </label>
  );
}

export function Slider({ label, value, min, max, step, format, onChange, error }:
{ label: string; value: number; min: number; max: number; step: number; format?: (v: number) => string;
  onChange: (v: number) => void; error?: string | null }) {
  return (
    <Field label={`${label}: ${format ? format(value) : value}`} error={error}>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </Field>
  );
}
