import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, View } from 'react-native';
import { formatBytes, formatPercent, formatSpeed } from '@las/core';
import type { Model } from '@las/types';

import { Button, ProgressBar, Row, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { queryClient, qk } from '@/lib/queryClient';
import { isDownloadActive, useDownloads } from '@/state/downloads';
import { useSession } from '@/state/session';
import { toast } from '@/state/toast';

/** Download / pause / resume / cancel / load / unload / make default, shared by the list and detail screens. */
export function ModelActions({ model }: { model: Model }) {
  const { t, i18n } = useTranslation();
  const live = useDownloads((s) => s.byModel[model.id]);
  const accountMode = useSession((s) => s.accountMode);
  const d = live ?? model.download ?? null;
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (key: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(key);
    try {
      await fn();
      if (done) toast(done, 'success');
      await queryClient.invalidateQueries({ queryKey: qk.models });
    } catch (e) {
      haptics.error();
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(null);
    }
  };

  const confirmDownload = () => {
    Alert.alert(
      t('models.downloadTitle', { name: model.name }),
      t('models.downloadBody', { size: formatBytes(model.missing_bytes || model.download_bytes, i18n.language), license: model.license }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('models.download'), onPress: () => void run('download', async () => {
          await api.downloadModel(model.id, true);
          const list = await api.downloads();
          useDownloads.getState().putAll(list.items);
        }) },
      ],
    );
  };

  if (accountMode) return null;

  if (isDownloadActive(d) && d) {
    const frac = d.total_bytes ? (d.done_bytes ?? 0) / d.total_bytes : null;
    return (
      <View style={{ gap: 8 }}>
        <Row style={{ justifyContent: 'space-between' }}>
          <Text variant="label" tone="signal">
            {d.status === 'paused' ? t('models.paused') : d.status === 'queued' ? t('models.queuedDl') : t('models.downloading')}
            {frac !== null ? ` · ${formatPercent(frac)}` : ''}
          </Text>
          <Text variant="mono" tone="secondary">{d.status === 'downloading' ? formatSpeed(d.bytes_per_s) : ''}</Text>
        </Row>
        <ProgressBar value={d.status === 'queued' ? null : frac} />
        <Text variant="caption" tone="tertiary" numberOfLines={1}>
          {formatBytes(d.done_bytes, i18n.language)} / {formatBytes(d.total_bytes, i18n.language)}{d.current_file ? ` · ${d.current_file}` : ''}
        </Text>
        <Row>
          {d.status === 'paused'
            ? <Button compact variant="secondary" icon="play" title={t('models.resume')} loading={busy === 'resume'} onPress={() => void run('resume', () => api.resumeDownload(d.id))} />
            : <Button compact variant="secondary" icon="pause" title={t('models.pause')} loading={busy === 'pause'} onPress={() => void run('pause', () => api.pauseDownload(d.id))} />}
          <Button compact variant="ghost" title={t('models.cancelDl')} loading={busy === 'cancel'} onPress={() => void run('cancel', () => api.cancelDownload(d.id))} />
        </Row>
      </View>
    );
  }

  if (!model.installed) {
    return (
      <View style={{ gap: 6 }}>
        {d?.status === 'failed' ? <Text variant="caption" tone="danger">{t('models.failed')}: {d.error}</Text> : null}
        <Button compact icon="download" title={`${t('models.download')} · ${formatBytes(model.missing_bytes || model.download_bytes, i18n.language)}`}
          loading={busy === 'download'} onPress={confirmDownload} />
      </View>
    );
  }

  return (
    <Row style={{ flexWrap: 'wrap' }}>
      {model.resident
        ? <Button compact variant="secondary" title={t('models.unload')} loading={busy === 'unload'}
            onPress={() => void run('unload', () => api.unloadModel(model.id), t('models.unloaded'))} />
        : <Button compact variant="secondary" icon="bolt" title={t('models.load')} loading={busy === 'load'}
            onPress={() => void run('load', () => api.loadModel(model.id), t('models.loadQueued'))} />}
      {!model.is_default ? <Button compact variant="ghost" title={t('models.setDefault')} loading={busy === 'default'}
        onPress={() => void run('default', () => api.setDefaultModel(model.id))} /> : null}
    </Row>
  );
}
