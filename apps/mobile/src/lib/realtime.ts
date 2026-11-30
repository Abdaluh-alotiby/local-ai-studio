import { AppState, type AppStateStatus, type NativeEventSubscription } from 'react-native';
import { EventSocket, type SocketState } from '@las/api-client';
import { isTerminal } from '@las/core';
import type { Download, Job, WsEvent } from '@las/types';

import { api } from '@/lib/api';
import { notifyJobFinished } from '@/lib/notify';
import { queryClient, qk } from '@/lib/queryClient';
import { useDownloads } from '@/state/downloads';
import { useJobs } from '@/state/jobs';
import { usePrefs } from '@/state/prefs';
import { useSession, type Connection } from '@/state/session';

const POLL_MS = 3000;
const REPROBE_MS = 10_000;

/**
 * Keeps the app in sync with the PC:
 * - three authenticated WebSockets (jobs, downloads, system telemetry) that resume by seq;
 * - REST polling of active jobs whenever the jobs socket is not open (never stuck on stale state);
 * - a full resync when the app returns to the foreground (iOS suspends sockets in background);
 * - LAN ↔ Tailscale roaming by re-probing every known server URL while offline.
 */
class Realtime {
  private sockets: Partial<Record<'jobs' | 'downloads' | 'system', EventSocket>> = {};
  private timer: ReturnType<typeof setInterval> | null = null;
  private appSub: NativeEventSubscription | null = null;
  private appState: AppStateStatus = (AppState.currentState ?? 'active') as AppStateStatus;
  private lastReprobe = 0;
  private notified = new Set<string>();

  start(): void {
    if (this.timer) return;
    const make = (channel: 'jobs' | 'downloads' | 'system') => new EventSocket({
      channel,
      url: () => api.wsUrl(channel),
      token: () => api.accessToken(),
      onEvent: (ev) => this.onEvent(ev),
      onTelemetry: channel === 'system' ? (t) => useSession.getState().setTelemetry(t) : undefined,
      onState: channel === 'jobs' ? (s) => this.onJobsSocket(s) : undefined,
      onAuthError: async () => {
        try { return !!(await api.accessToken()) && api.isPaired; } catch { return false; }
      },
    });
    this.sockets = { jobs: make('jobs'), downloads: make('downloads'), system: make('system') };
    for (const s of Object.values(this.sockets)) s.start();
    this.appSub = AppState.addEventListener('change', (s) => this.onAppState(s));
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    void this.resync();
  }

  stop(): void {
    for (const s of Object.values(this.sockets)) s.stop();
    this.sockets = {};
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.appSub?.remove();
    this.appSub = null;
  }

  /** Reconnect immediately (e.g. after re-pairing or a server address change). */
  kick(): void {
    for (const s of Object.values(this.sockets)) s.kick();
  }

  private onJobsSocket(s: SocketState) {
    const map: Record<SocketState, Connection> = {
      idle: 'connecting', connecting: 'connecting', open: 'online', reconnecting: 'reconnecting', closed: 'offline',
    };
    useSession.getState().setConnection(map[s]);
    if (s === 'open') void this.resync();
  }

  private onAppState(s: AppStateStatus) {
    const wasBackground = this.appState !== 'active';
    this.appState = s;
    if (s === 'active' && wasBackground) {
      this.kick();
      void this.resync();
    }
  }

  private onEvent(ev: WsEvent) {
    const data = ev.data as Record<string, unknown>;
    if (ev.channel === 'jobs') {
      useJobs.getState().apply(ev);
      const job = data.job as Job | undefined;
      if (job && isTerminal(job.status)) this.onJobFinished(job);
      if (ev.event === 'job.queued' || ev.event === 'queue.paused' || ev.event === 'queue.resumed') {
        void queryClient.invalidateQueries({ queryKey: qk.system });
        void queryClient.invalidateQueries({ queryKey: qk.settings });
      }
    } else if (ev.channel === 'downloads') {
      const d = data.download as Download | undefined;
      if (d) useDownloads.getState().put(d);
      if (ev.event !== 'download.progress') {
        void queryClient.invalidateQueries({ queryKey: qk.models });
        void queryClient.invalidateQueries({ queryKey: qk.storage });
      }
    } else if (ev.channel === 'system') {
      void queryClient.invalidateQueries({ queryKey: qk.system });
      if (ev.event === 'models.unloaded') void queryClient.invalidateQueries({ queryKey: qk.models });
    }
  }

  private onJobFinished(job: Job) {
    void queryClient.invalidateQueries({ queryKey: ['media'] });
    void queryClient.invalidateQueries({ queryKey: qk.jobs });
    void queryClient.invalidateQueries({ queryKey: qk.system });
    if (this.notified.has(job.id)) return;
    this.notified.add(job.id);
    if (this.appState !== 'active' && usePrefs.getState().notifyOnComplete) void notifyJobFinished(job);
  }

  /** Snapshot of recent jobs and downloads; catches up on anything missed while disconnected. */
  async resync(): Promise<void> {
    if (!api.isPaired) return;
    try {
      const before = useJobs.getState().jobs;
      const list = await api.jobs({ limit: 40 });
      useJobs.getState().upsert(list.items);
      for (const j of list.items) {
        const prev = before[j.id];
        if (prev && !isTerminal(prev.status) && isTerminal(j.status)) this.onJobFinished(j);
      }
      const dls = await api.downloads();
      useDownloads.getState().putAll(dls.items);
    } catch {
      // Offline: polling and re-probing below take over.
    }
  }

  private async tick() {
    if (!api.isPaired || this.appState !== 'active') return;
    const connection = useSession.getState().connection;
    if (connection === 'online') return;
    // Socket down: poll the jobs that are still running so progress never freezes silently.
    const active = Object.values(useJobs.getState().jobs).filter((j) => !isTerminal(j.status));
    const results = await Promise.allSettled(active.map((j) => api.job(j.id)));
    const fresh = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    useJobs.getState().upsert(fresh);
    for (const j of fresh) if (isTerminal(j.status)) this.onJobFinished(j);
    if (results.length && results.every((r) => r.status === 'rejected') || !results.length) {
      if (Date.now() - this.lastReprobe > REPROBE_MS) {
        this.lastReprobe = Date.now();
        if (await useSession.getState().reprobe()) this.kick();
      }
    }
  }
}

export const realtime = new Realtime();
