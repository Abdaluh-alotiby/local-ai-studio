import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { formatBytes, formatSpeed } from '@las/core';
import type { Download, Model } from '@las/types';

import { errorText } from '../i18n';
import { api, confirmDialog, las, qk, toast, useStudio } from '../lib';
import { Button, Card, Progress, Section } from '../ui';

export default function Models() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const models = useQuery({ queryKey: qk.models, queryFn: () => api.models() });
  const downloads = useQuery({ queryKey: qk.downloads, queryFn: () => api.downloads() });
  const storage = useQuery({ queryKey: qk.storage, queryFn: () => api.storage() });
  const live = useStudio((s) => s.downloads);

  // A finished download changes what is installed.
  const done = Object.values(live).filter((d) => d.status === 'completed').length;
  useEffect(() => { if (done) void qc.invalidateQueries({ queryKey: qk.models }); }, [done, qc]);

  const dlFor = (m: Model): Download | null => {
    const fromList = (downloads.data?.items ?? []).filter((d) => d.model_id === m.id);
    const candidates = [...fromList.map((d) => live[d.id] ?? d), ...Object.values(live).filter((d) => d.model_id === m.id)];
    return candidates.sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0] ?? m.download ?? null;
  };

  const groups: { kind: 'image' | 'video'; items: Model[] }[] = (['image', 'video'] as const)
    .map((kind) => ({ kind, items: (models.data?.items ?? []).filter((m) => m.kind === kind) }));
  const s = storage.data?.models ?? Object.values(storage.data ?? {})[0];

  return (
    <div className="screen models">
      <header className="toolbar">
        <h1>{t('nav.models')}</h1>
        <div className="grow" />
        {s ? <span className="muted small">{t('models.storage')}: {t('models.free', { free: s.free_gb.toFixed(0), total: s.total_gb.toFixed(0) })}</span> : null}
        <Button small variant="ghost" icon="refresh" onClick={() => void qc.invalidateQueries()}>{t('common.refresh')}</Button>
      </header>
      <div className="grid-scroll">
        {models.isLoading ? <span className="spinner big" /> : groups.map((g) => (
          <Section key={g.kind} title={t(`models.${g.kind}`)}>
            <div className="model-list">
              {g.items.map((m) => <ModelCard key={m.id} m={m} dl={dlFor(m)} lang={i18n.language} />)}
            </div>
          </Section>
        ))}
      </div>
    </div>
  );
}

function ModelCard({ m, dl, lang }: { m: Model; dl: Download | null; lang: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const active = dl && ['queued', 'downloading', 'paused'].includes(dl.status);
  const frac = dl && dl.total_bytes ? (dl.done_bytes ?? 0) / dl.total_bytes : null;

  async function run(key: string, fn: () => Promise<unknown>, ok?: string) {
    setBusy(key);
    try {
      await fn();
      if (ok) toast(ok, 'success');
      void qc.invalidateQueries({ queryKey: qk.models });
      void qc.invalidateQueries({ queryKey: qk.downloads });
    } catch (e) { toast(errorText(e), 'error'); } finally { setBusy(null); }
  }

  async function download() {
    const size = formatBytes(m.missing_bytes ?? m.download_bytes, lang);
    const ok = await confirmDialog({
      title: t('models.downloadTitle', { name: m.name }), confirm: t('models.download'),
      body: t('models.downloadBody', { size, license: m.license ?? '?' }),
    });
    if (ok) await run('download', () => api.downloadModel(m.id, true));
  }

  return (
    <Card className="model">
      <div className="row between">
        <div>
          <h3>{m.name}</h3>
          <div className="muted small">{m.provider} · {m.quantization ?? ''} · {formatBytes(m.download_bytes, lang)}</div>
        </div>
        <div className="row">
          {m.is_default ? <span className="pill">{t('models.default')}</span> : null}
          {m.resident ? <span className="pill signal">{t('models.resident')}</span> : null}
          {m.installed ? <span className="pill ok">{t('models.installed')}</span> : null}
        </div>
      </div>
      {m.description ? <p className="muted small">{m.description}</p> : null}
      <div className="chips">{m.tasks.map((x) => <span key={x} className="tag">{t(`models.tasks.${x}`, { defaultValue: x })}</span>)}</div>
      {m.license ? (
        <div className="small muted">
          {t('models.license')}: {m.license_url ? (
            <button type="button" className="link" onClick={() => void las().app({ action: 'openExternal', url: m.license_url! })}>{m.license}</button>
          ) : m.license}
        </div>
      ) : null}

      {active && dl ? (
        <div className="stack">
          <div className="row between small">
            <span>{dl.status === 'paused' ? t('models.paused') : dl.status === 'queued' ? t('models.queuedDl') : t('models.downloading')}</span>
            <span className="mono muted">{formatBytes(dl.done_bytes, lang)} / {formatBytes(dl.total_bytes, lang)}{dl.status === 'downloading' ? ` · ${formatSpeed(dl.bytes_per_s)}` : ''}</span>
          </div>
          <Progress value={dl.status === 'queued' ? null : frac} tone="accent" />
          <div className="row">
            {dl.status === 'paused'
              ? <Button small onClick={() => void run('resume', () => api.resumeDownload(dl.id))}>{t('models.resume')}</Button>
              : <Button small onClick={() => void run('pause', () => api.pauseDownload(dl.id))}>{t('models.pause')}</Button>}
            <Button small variant="ghost" onClick={() => void run('cancel', () => api.cancelDownload(dl.id))}>{t('models.cancelDl')}</Button>
          </div>
        </div>
      ) : null}
      {dl?.status === 'failed' ? <div className="error small">{t('models.failed')}: {dl.error}</div> : null}

      <div className="row">
        {!m.installed && !active ? <Button variant="primary" small icon="download" loading={busy === 'download'} onClick={() => void download()}>{t('models.download')}</Button> : null}
        {m.installed ? (
          <>
            {m.resident
              ? <Button small loading={busy === 'unload'} onClick={() => void run('unload', () => api.unloadModel(m.id), t('models.unloaded'))}>{t('models.unload')}</Button>
              : <Button small loading={busy === 'load'} onClick={() => void run('load', () => api.loadModel(m.id), t('models.loadQueued'))}>{t('models.load')}</Button>}
            {!m.is_default ? <Button small variant="ghost" loading={busy === 'default'} onClick={() => void run('default', () => api.setDefaultModel(m.id))}>{t('models.setDefault')}</Button> : null}
            <Button small variant="ghost" loading={busy === 'remove'} onClick={() => void confirmDialog({
              title: t('models.remove'), body: t('models.removeConfirm', { name: m.name }), confirm: t('models.remove'), danger: true,
            }).then((ok) => { if (ok) void run('remove', () => api.removeModel(m.id)); })}>{t('models.remove')}</Button>
          </>
        ) : null}
      </div>
    </Card>
  );
}
