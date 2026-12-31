import { QueryClient } from '@tanstack/react-query';
import { create } from 'zustand';

import type { ApiClient } from '@las/api-client';
import { applyJobEvent, isTerminal } from '@las/core';
import type { Download, Job, WsEvent, WsTelemetry } from '@las/types';

import type {
  ApiMethod, AppInfo, BackendAction, BackendState, ConnMsg, ConnState, DesktopSettings, IpcResult, MediaMsg, UploadMsg,
} from '../shared/contract';
import type { LasBridge } from '../preload';

declare global {
  interface Window { las: LasBridge }
}

/** The bridge, or a stub that fails every call (component tests and a broken preload). */
export const las = (): LasBridge => window.las;

export class StudioError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) {
    super(message);
  }
  get fieldErrors(): Record<string, string> {
    return this.code === 'invalid_parameters' && this.details && typeof this.details === 'object'
      ? (this.details as Record<string, string>) : {};
  }
}

export function unwrap<T>(r: IpcResult<T> | undefined): T {
  if (!r) throw new StudioError(500, 'invalid_ipc', 'No response from the app');
  if (r.ok) return r.data;
  throw new StudioError(r.error.status, r.error.code, r.error.message, r.error.details);
}

type Fn = (...args: never[]) => unknown;
type Api = { [K in ApiMethod]: ApiClient[K] extends Fn ? (...a: Parameters<ApiClient[K]>) => ReturnType<ApiClient[K]> : never };

/**
 * The studio API as the renderer sees it: same method names and types as @las/api-client, but every
 * call crosses IPC to the main process (which holds the token and validates the arguments).
 */
export const api: Api = new Proxy({} as Api, {
  get: (_t, method) => typeof method === 'string'
    ? async (...args: unknown[]) => unwrap(await las().api(method, args) as IpcResult<unknown>)
    : undefined,
});

export const backendCall = async (action: BackendAction) => unwrap(await las().backend(action) as IpcResult<BackendState>);
export const connCall = async (msg: ConnMsg) => unwrap(await las().conn(msg) as IpcResult<ConnState>);
export const mediaCall = async (msg: MediaMsg) => unwrap(await las().media(msg) as IpcResult<boolean>);
export const uploadFile = async (msg: UploadMsg) => unwrap(await las().upload(msg) as IpcResult<import('@las/types').Media>);
export const getSettings = async () => unwrap(await las().settings({ action: 'get' }) as IpcResult<DesktopSettings>);
export const setSettings = async (patch: Partial<DesktopSettings>) =>
  unwrap(await las().settings({ action: 'set', patch }) as IpcResult<DesktopSettings>);
export const appInfo = async () => unwrap(await las().app({ action: 'info' }) as IpcResult<AppInfo>);

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, staleTime: 5_000, refetchOnWindowFocus: false },
  },
});

export const qk = {
  models: ['models'] as const, downloads: ['downloads'] as const, media: ['media'] as const, jobs: ['jobs'] as const,
  devices: ['devices'] as const, settings: ['server-settings'] as const, system: ['system'] as const,
  storage: ['storage'] as const, presets: ['presets'] as const, films: ['films'] as const, personas: ['personas'] as const,
};

// ---- app state ----------------------------------------------------------------------------------
export type Screen = 'create' | 'films' | 'personas' | 'gallery' | 'queue' | 'models' | 'devices' | 'server' | 'settings' | 'more' | 'pixel' | 'dreamer';
export const SCREENS: Screen[] = ['create', 'films', 'personas', 'gallery', 'queue', 'models', 'devices', 'server', 'settings', 'more', 'dreamer'];

export interface NavParams { jobId?: string; mediaId?: string; inputId?: string; fromJob?: string; mode?: 'image' | 'video' }

/** A toast may carry one action, such as Undo after a delete; it then stays up longer. */
export interface ToastAction { label: string; run: () => void }
export interface Toast { id: number; text: string; tone: 'info' | 'error' | 'success'; action?: ToastAction }

/** Free VRAM below which the UI stops autoplaying video and suggests turning hardware acceleration off. */
export const TIGHT_VRAM_MB = 1200;

interface Studio {
  screen: Screen;
  params: NavParams;
  conn: ConnState | null;
  backend: BackendState | null;
  settings: DesktopSettings | null;
  info: AppInfo | null;
  telemetry: WsTelemetry | null;
  jobs: Record<string, Job>;
  /** job id → last preview timestamp, to bust the <img> cache. */
  previews: Record<string, number>;
  downloads: Record<string, Download>;
  toasts: Toast[];
  focusJob: string | null;
  go: (screen: Screen, params?: NavParams) => void;
  set: (p: Partial<Studio>) => void;
  upsertJobs: (jobs: Job[]) => void;
  applyEvent: (ev: WsEvent) => void;
  toast: (text: string, tone?: Toast['tone'], action?: ToastAction) => void;
  dismiss: (id: number) => void;
}

let toastId = 0;

export const useStudio = create<Studio>((set, get) => ({
  screen: 'create', params: {}, conn: null, backend: null, settings: null, info: null, telemetry: null,
  jobs: {}, previews: {}, downloads: {}, toasts: [], focusJob: null,
  go: (screen, params = {}) => set({ screen, params }),
  set: (p) => set(p),
  upsertJobs: (list) => {
    const jobs = { ...get().jobs };
    for (const j of list) {
      const prev = jobs[j.id];
      if (prev && isTerminal(prev.status) && !isTerminal(j.status)) continue;
      jobs[j.id] = j;
    }
    set({ jobs });
  },
  applyEvent: (ev) => {
    if (ev.channel === 'jobs') {
      if (ev.event === 'job.preview' && ev.job_id) {
        set({ previews: { ...get().previews, [ev.job_id]: Date.now() } });
        return;
      }
      const next = applyJobEvent(get().jobs, ev);
      if (next !== get().jobs) set({ jobs: next });
    } else if (ev.channel === 'downloads') {
      const d = (ev.data as { download?: Download }).download;
      if (d) set({ downloads: { ...get().downloads, [d.id]: d } });
    }
  },
  toast: (text, tone = 'info', action) => {
    const id = ++toastId;
    set({ toasts: [...get().toasts.slice(-3), { id, text, tone, action }] });
    setTimeout(() => get().dismiss(id), action ? 8000 : tone === 'error' ? 6000 : 3500);
  },
  dismiss: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}));

export const toast = (text: string, tone?: Toast['tone'], action?: ToastAction) => useStudio.getState().toast(text, tone, action);

export function freeVramMb(t: WsTelemetry | null): number | null {
  const g = t?.gpu;
  if (!g || !g.available || g.mem_total_mb == null || g.mem_used_mb == null) return null;
  return g.mem_total_mb - g.mem_used_mb;
}

/** True while generation needs the GPU memory: the UI then avoids decoding video on the GPU. */
export function useGpuTight(): boolean {
  return useStudio((s) => {
    const free = freeVramMb(s.telemetry);
    return free !== null && free < TIGHT_VRAM_MB && !!s.settings?.hardwareAcceleration;
  });
}

/** Ask the user to confirm (native-looking modal rendered by <Dialogs/>). */
interface Ask { title: string; body?: string; confirm: string; danger?: boolean; resolve: (ok: boolean) => void }
export const useDialog = create<{ ask: Ask | null }>(() => ({ ask: null }));
export function confirmDialog(o: Omit<Ask, 'resolve'>): Promise<boolean> {
  return new Promise((resolve) => useDialog.setState({ ask: { ...o, resolve } }));
}

export const isTyping = (e: KeyboardEvent): boolean => {
  const el = e.target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

export function relTime(iso: string | null | undefined, locale: string): string {
  if (!iso) return '';
  const s = (Date.parse(iso) - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const abs = Math.abs(s);
  if (abs < 60) return rtf.format(Math.round(s), 'second');
  if (abs < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  return rtf.format(Math.round(s / 86400), 'day');
}
