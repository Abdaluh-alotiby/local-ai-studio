import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { errorText } from '../i18n';
import { api, backendCall, confirmDialog, qk, toast, useStudio } from '../lib';
import { Banner, Button, Card, Section, Segmented } from '../ui';

type Source = 'worker' | 'gateway' | 'comfyui';
const IDLE = [0, 5, 10, 15, 30, 60];

/** Start/stop the local studio processes, queue control, GPU memory, logs. */
export default function Server() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const backend = useStudio((s) => s.backend);
  const conn = useStudio((s) => s.conn);
  const telemetry = useStudio((s) => s.telemetry);
  const connected = conn?.status === 'connected';
  const remote = conn?.mode === 'remote';
  const [busy, setBusy] = useState<string | null>(null);
  const [source, setSource] = useState<Source>('worker');
  const logRef = useRef<HTMLPreElement>(null);

  const settings = useQuery({ queryKey: qk.settings, queryFn: () => api.settings(), enabled: connected });
  const system = useQuery({ queryKey: qk.system, queryFn: () => api.systemInfo(), enabled: connected, refetchInterval: 5000 });
  const logs = useQuery({ queryKey: ['logs', source], queryFn: () => api.logs(source, 300), enabled: connected, refetchInterval: 4000 });
  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight }); }, [logs.data]);

  async function run(key: string, fn: () => Promise<unknown>, ok?: string) {
    setBusy(key);
    try { await fn(); if (ok) toast(ok, 'success'); void qc.invalidateQueries(); }
    catch (e) { toast(errorText(e), 'error'); } finally { setBusy(null); }
  }

  const status = backend?.status ?? 'stopped';
  const running = status === 'running';
  const paused = telemetry?.queue.paused ?? settings.data?.queue_paused ?? false;
  const w = system.data?.worker;
  const lines = (logs.data as { lines?: string[] } | undefined)?.lines ?? [];

  return (
    <div className="screen server">
      <header className="toolbar"><h1>{t('nav.server')}</h1></header>
      <div className="grid-scroll two-col">
        <Section title={t('server.process')}>
          <Card>
            {remote ? <Banner>{t('server.remoteNote')}</Banner> : (
              <>
                <div className="row between">
                  <span className={`status-dot ${status}`}>{t(`backend.${status}`)}</span>
                  <span className="muted small mono truncate" title={backend?.root ?? ''}>{backend?.root ?? ''}</span>
                </div>
                {backend?.detail ? <div className="small muted">{backend.detail}</div> : null}
                <div className="row">
                  {!running ? (
                    <Button variant="primary" icon="play" loading={busy === 'start' || status === 'starting'} disabled={status === 'not_found'}
                      onClick={() => void run('start', () => backendCall('start'))}>{t('server.start')}</Button>
                  ) : (
                    <>
                      <Button icon="refresh" loading={busy === 'restart'} onClick={() => void run('restart', () => backendCall('restart'))}>{t('server.restart')}</Button>
                      <Button variant="danger" icon="stop" loading={busy === 'stop'} onClick={() => void confirmDialog({
                        title: t('server.stop'), body: t('server.stopConfirm'), confirm: t('server.stop'), danger: true,
                      }).then((ok) => { if (ok) void run('stop', () => backendCall('stop')); })}>{t('server.stop')}</Button>
                    </>
                  )}
                  <Button variant="ghost" icon="folder" onClick={() => void run('logs', () => backendCall('openLogs'))}>{t('server.openLogs')}</Button>
                  <Button variant="ghost" onClick={() => void run('root', () => backendCall('chooseRoot'))}>{t('server.chooseFolder')}</Button>
                </div>
              </>
            )}
            {w ? (
              <dl className="small">
                <dt>{t('server.worker')}</dt><dd>{w.online ? t('server.up') : t('server.down')}</dd>
                <dt>{t('server.engine')}</dt><dd>{w.comfyui_up ? t('server.up') : t('server.down')}{w.comfyui_restarts ? ` · ${t('server.restarts', { count: w.comfyui_restarts })}` : ''}</dd>
                {system.data?.server ? <><dt>API</dt><dd className="mono">{String((system.data.server as Record<string, unknown>).version ?? '')}</dd></> : null}
              </dl>
            ) : null}
          </Card>
        </Section>

        <Section title={t('server.queue')}>
          <Card>
            <div className="row">
              <Button icon={paused ? 'play' : 'pause'} disabled={!connected} loading={busy === 'queue'}
                onClick={() => void run('queue', () => (paused ? api.resumeQueue() : api.pauseQueue()))}>
                {paused ? t('server.resume') : t('server.pause')}
              </Button>
              <Button disabled={!connected} loading={busy === 'unload'} onClick={() => void run('unload', () => api.unloadAll(), t('server.unloadRequested'))}>
                {t('server.unload')}
              </Button>
            </div>
            <div className="label">{t('server.idleUnload')}</div>
            <div className="chips">
              {IDLE.map((m) => (
                <button key={m} type="button" className={`chip${settings.data?.idle_unload_minutes === m ? ' selected' : ''}`} disabled={!connected}
                  onClick={() => void run('idle', () => api.patchSettings({ idle_unload_minutes: m }))}>
                  {m === 0 ? t('server.never') : t('server.minutes', { count: m })}
                </button>
              ))}
            </div>
          </Card>
        </Section>

        <Section title={t('server.logs')} actions={
          <Segmented value={source} onChange={setSource}
            options={(['worker', 'gateway', 'comfyui'] as const).map((s) => ({ value: s, label: t(`server.logSources.${s}`) }))} />
        }>
          <pre ref={logRef} className="logs mono">{lines.length ? lines.join('\n') : t('server.noLogs')}</pre>
        </Section>
      </div>
    </div>
  );
}
