import { Menu, Tray, type NativeImage } from 'electron';

import type { Job, WsEvent, WsTelemetry } from '@las/types';

import type { BackendState, ConnState } from '../shared/contract';

export interface TrayActions {
  show: () => void;
  pauseQueue: () => void;
  resumeQueue: () => void;
  startBackend: () => void;
  stopBackend: () => void;
  quit: () => void;
}

type Lang = 'en' | 'ar';
const T = {
  en: {
    open: 'Open Local AI Studio', pause: 'Pause queue', resume: 'Resume queue', start: 'Start server',
    stop: 'Stop server', quit: 'Quit', idle: 'Idle', paused: 'Queue paused', stopped: 'Server stopped',
    disconnected: 'Not connected', queued: (n: number) => `${n} queued`, working: 'Working',
    generating: (p: number) => `Generating ${p}%`,
  },
  ar: {
    open: 'فتح Local AI Studio', pause: 'إيقاف الطابور مؤقتًا', resume: 'استئناف الطابور', start: 'تشغيل الخادم',
    stop: 'إيقاف الخادم', quit: 'خروج', idle: 'خامل', paused: 'الطابور متوقف مؤقتًا', stopped: 'الخادم متوقف',
    disconnected: 'غير متصل', queued: (n: number) => `${n} في الانتظار`, working: 'قيد العمل',
    generating: (p: number) => `جارٍ التوليد ${p}%`,
  },
};

/** Tray icon: queue status, current job progress, pause/resume, server start/stop, quit. */
export class StudioTray {
  private tray: Tray;
  private conn: ConnState | null = null;
  private backend: BackendState | null = null;
  private queue = { paused: false, queued: 0, running: 0 };
  private current: { id: string; stage: string; progress: number | null } | null = null;
  private lastRender = '';

  constructor(icon: NativeImage, private readonly actions: TrayActions, private lang: () => Lang) {
    this.tray = new Tray(icon);
    this.tray.on('click', () => actions.show());
    this.render();
  }

  setConn(s: ConnState): void { this.conn = s; this.render(); }
  setBackend(s: BackendState): void { this.backend = s; this.render(); }

  onTelemetry(t: WsTelemetry): void {
    this.queue = { paused: t.queue.paused, queued: t.queue.queued, running: t.queue.running };
    if (!t.queue.running) this.current = null;
    this.render();
  }

  onEvent(ev: WsEvent): void {
    if (ev.channel !== 'jobs') return;
    if (ev.event === 'queue.paused') this.queue.paused = true;
    if (ev.event === 'queue.resumed') this.queue.paused = false;
    const job = (ev.data as { job?: Job }).job;
    if (ev.event === 'job.progress' && ev.job_id) {
      const d = ev.data as { stage?: string; progress?: number | null };
      this.current = { id: ev.job_id, stage: d.stage ?? 'generating', progress: typeof d.progress === 'number' ? d.progress : null };
    } else if (job && ['completed', 'failed', 'cancelled', 'interrupted'].includes(job.status) && this.current?.id === job.id) {
      this.current = null;
    }
    this.render();
  }

  status(): string {
    const t = T[this.lang()];
    if (this.backend?.status === 'stopped' || this.backend?.status === 'not_found') return t.stopped;
    if (this.conn?.status !== 'connected') return t.disconnected;
    const parts: string[] = [];
    if (this.current) {
      parts.push(this.current.stage === 'generating' && this.current.progress !== null
        ? t.generating(Math.round(this.current.progress * 100)) : t.working);
    }
    if (this.queue.queued) parts.push(t.queued(this.queue.queued));
    if (this.queue.paused) parts.push(t.paused);
    return parts.join(' · ') || t.idle;
  }

  private render(): void {
    const t = T[this.lang()];
    const status = this.status();
    const local = this.conn?.mode !== 'remote';
    const running = this.backend?.status === 'running';
    const key = JSON.stringify([status, local, running, this.queue.paused, this.lang(), this.conn?.status]);
    if (key === this.lastRender) return;
    this.lastRender = key;
    this.tray.setToolTip(`Local AI Studio: ${status}`);
    this.tray.setContextMenu(Menu.buildFromTemplate([
      { label: t.open, click: () => this.actions.show() },
      { label: status, enabled: false },
      { type: 'separator' },
      this.queue.paused
        ? { label: t.resume, click: () => this.actions.resumeQueue(), enabled: this.conn?.status === 'connected' }
        : { label: t.pause, click: () => this.actions.pauseQueue(), enabled: this.conn?.status === 'connected' },
      ...(local ? [running
        ? { label: t.stop, click: () => this.actions.stopBackend() }
        : { label: t.start, click: () => this.actions.startBackend(), enabled: this.backend?.status !== 'not_found' }] : []),
      { type: 'separator' },
      { label: t.quit, click: () => this.actions.quit() },
    ]));
  }

  destroy(): void { this.tray.destroy(); }
}
