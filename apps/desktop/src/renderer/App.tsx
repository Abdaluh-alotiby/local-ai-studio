import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { formatMemory } from '@las/core';
import type { WsEvent, WsTelemetry } from '@las/types';

import { CH, type BackendState, type ConnState, type DesktopSettings } from '../shared/contract';
import { errorText } from './i18n';
import { SCREENS, freeVramMb, isTyping, las, qk, queryClient, setSettings, useGpuTight, useStudio, type NavParams, type Screen } from './lib';
import Connect from './screens/Connect';
import Create from './screens/Create';
import Devices from './screens/Devices';
import Gallery from './screens/Gallery';
import Models from './screens/Models';
import Queue from './screens/Queue';
import Server from './screens/Server';
import Settings from './screens/Settings';
import { Banner, Button, Dialogs, Icon, Progress, Toasts, type IconName } from './ui';

const ICONS: Record<Screen, IconName> = {
  create: 'sparkles', gallery: 'gallery', queue: 'queue', models: 'models', devices: 'devices', server: 'server', settings: 'settings',
};

/** Which queries an event makes stale. Job snapshots go straight into the store. */
function invalidateFor(ev: WsEvent): void {
  const e = ev.event;
  if (e === 'job.completed' || e.startsWith('media.')) void queryClient.invalidateQueries({ queryKey: qk.media });
  if (e === 'job.completed' || e === 'job.failed' || e === 'job.cancelled' || e === 'job.queued') void queryClient.invalidateQueries({ queryKey: qk.jobs });
  if (e.startsWith('model.') || e === 'download.completed' || e === 'job.completed') void queryClient.invalidateQueries({ queryKey: qk.models });
  if (e.startsWith('download.') && e !== 'download.progress') void queryClient.invalidateQueries({ queryKey: qk.downloads });
  if (e.startsWith('queue.')) void queryClient.invalidateQueries({ queryKey: qk.settings });
}

function useBridge(): void {
  useEffect(() => {
    const s = useStudio.getState();
    const offs = [
      las().on(CH.event, (p) => { const ev = p as WsEvent; useStudio.getState().applyEvent(ev); invalidateFor(ev); }),
      las().on(CH.telemetry, (p) => useStudio.getState().set({ telemetry: p as WsTelemetry })),
      las().on(CH.state, (p) => {
        const st = p as { conn?: ConnState; backend?: BackendState; settings?: DesktopSettings };
        const prev = useStudio.getState().conn;
        useStudio.getState().set(st);
        if (st.conn?.status === 'connected' && prev?.status !== 'connected') void queryClient.invalidateQueries();
      }),
      las().on(CH.navigate, (p) => {
        const n = p as { screen?: Screen; jobId?: string };
        if (n.screen && SCREENS.includes(n.screen)) useStudio.getState().go(n.screen, { jobId: n.jobId } satisfies NavParams);
      }),
    ];
    void Promise.all([las().conn({ action: 'status' }), las().backend('status')]).then(([c, b]) => {
      if (c.ok) s.set({ conn: c.data as ConnState });
      if (b.ok) s.set({ backend: b.data as BackendState });
    });
    void las().app({ action: 'ready' });
    return () => { for (const off of offs) off(); };
  }, []);
}

function useShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.shiftKey) return;
      const n = Number(e.key);
      if (n >= 1 && n <= SCREENS.length) { e.preventDefault(); useStudio.getState().go(SCREENS[n - 1]!); }
      if (e.key === ',' && !isTyping(e)) { e.preventDefault(); useStudio.getState().go('settings'); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

function useTheme(): void {
  const theme = useStudio((s) => s.settings?.theme ?? 'system');
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const apply = () => { document.documentElement.dataset.theme = theme === 'system' ? (mq.matches ? 'light' : 'dark') : theme; };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);
}

function Telemetry() {
  const { t } = useTranslation();
  const tm = useStudio((s) => s.telemetry);
  const tight = useGpuTight();
  const set = useStudio((s) => s.set);
  if (!tm) return null;
  const g = tm.gpu;
  const vram = g.mem_total_mb ? (g.mem_used_mb ?? 0) / g.mem_total_mb : null;
  const ram = tm.memory.total_mb ? tm.memory.used_mb / tm.memory.total_mb : null;
  const free = freeVramMb(tm);
  return (
    <div className="telemetry" aria-label={t('telemetry.title')}>
      <div className="row between small"><strong className="truncate">{g.name ?? t('telemetry.title')}</strong>
        <span className="muted mono">{g.temperature_c != null ? `${g.temperature_c}°C` : ''}</span></div>
      <div className="metric"><span>{t('telemetry.vram')}</span><span className="mono">{formatMemory(g.mem_used_mb, g.mem_total_mb)}</span></div>
      <Progress value={vram} tone={free !== null && free < 1200 ? 'accent' : 'signal'} />
      <div className="metric"><span>{t('telemetry.load')}</span><span className="mono">{g.util_percent ?? 0}%{g.power_w != null ? ` · ${Math.round(g.power_w)} W` : ''}</span></div>
      <Progress value={g.util_percent != null ? g.util_percent / 100 : null} />
      <div className="metric"><span>{t('telemetry.ram')}</span><span className="mono">{formatMemory(tm.memory.used_mb, tm.memory.total_mb)}</span></div>
      <Progress value={ram} />
      <div className="metric"><span>{t('telemetry.queue')}</span>
        <span>{tm.queue.paused ? t('telemetry.paused') : t('telemetry.queueState', { running: tm.queue.running, queued: tm.queue.queued })}</span></div>
      {!tm.worker.online ? <div className="warn small">{t('telemetry.worker')}: {t('telemetry.offline')}</div> : null}
      {tight ? (
        <div className="small warn">
          {t('telemetry.tight')}{' '}
          <button type="button" className="link" onClick={() => void setSettings({ hardwareAcceleration: false })
            .then((s) => { set({ settings: s }); useStudio.getState().go('settings'); })}>{t('telemetry.tightAction')}</button>
        </div>
      ) : null}
    </div>
  );
}

function ConnBadge() {
  const { t } = useTranslation();
  const conn = useStudio((s) => s.conn);
  const backend = useStudio((s) => s.backend);
  const status = conn?.status ?? 'connecting';
  return (
    <div className={`conn-badge ${status}`} title={conn?.baseUrl ?? ''}>
      <span className="dot" />
      <span className="truncate">{t(`conn.${status}`)} · {conn?.mode === 'remote' ? t('conn.remote') : t('conn.local')}</span>
      {conn?.mode !== 'remote' && backend && backend.status !== 'running' ? <span className="muted">({t(`backend.${backend.status}`)})</span> : null}
    </div>
  );
}

const BODY: Record<Screen, () => React.JSX.Element | null> = {
  create: Create, gallery: Gallery, queue: Queue, models: Models, devices: Devices, server: Server, settings: Settings,
};

export default function App() {
  const { t } = useTranslation();
  useBridge();
  useShortcuts();
  useTheme();
  const screen = useStudio((s) => s.screen);
  const go = useStudio((s) => s.go);
  const conn = useStudio((s) => s.conn);
  const running = useStudio((s) => Object.values(s.jobs).filter((j) => !['completed', 'failed', 'cancelled', 'interrupted'].includes(j.status)).length);
  const connected = conn?.status === 'connected';
  // Server and Settings stay usable without a connection (start the server, change settings).
  const needsConnect = !!conn && !connected && conn.status !== 'connecting' && screen !== 'server' && screen !== 'settings';
  const Body = BODY[screen];

  return (
    <div className="app">
      <nav className="sidebar" aria-label="Main">
        <div className="brand"><img src="./icon.png" alt="" width={28} height={28} /><span>Local AI Studio</span></div>
        <ul>
          {SCREENS.map((s, i) => (
            <li key={s}>
              <button type="button" className={screen === s ? 'on' : ''} aria-current={screen === s ? 'page' : undefined}
                onClick={() => go(s)} title={`${t(`nav.${s}`)} (Ctrl+${i + 1})`}>
                <Icon name={ICONS[s]} /><span>{t(`nav.${s}`)}</span>
                {s === 'queue' && running ? <span className="count">{running}</span> : null}
              </button>
            </li>
          ))}
        </ul>
        <div className="grow" />
        <Telemetry />
        <ConnBadge />
      </nav>
      <div className="main">
        {conn && conn.status === 'disconnected' && !needsConnect ? (
          <Banner tone="warning" action={<Button small onClick={() => void las().conn({ action: 'useLocal' })}>{t('common.retry')}</Button>}>
            {conn.error ? errorText(conn.error) : t('conn.disconnected')}
          </Banner>
        ) : null}
        {needsConnect ? <Connect /> : <Body />}
      </div>
      <Dialogs />
      <Toasts />
    </div>
  );
}
