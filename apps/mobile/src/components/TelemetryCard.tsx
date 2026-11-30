import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { formatMemory } from '@las/core';
import type { Gpu, Memory, QueueSummary, WorkerStatus } from '@las/types';

import { Icon } from '@/components/Icon';
import { Button, Card, ProgressBar, Row, Text } from '@/components/ui';
import { api } from '@/lib/api';
import { qk } from '@/lib/queryClient';
import { useSession } from '@/state/session';
import { useTheme } from '@/theme';

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'warning' | 'danger' }) {
  return (
    <View style={{ flex: 1, gap: 2 }} accessible accessibilityLabel={`${label} ${value}`}>
      <Text variant="overline" tone="tertiary">{label}</Text>
      <Text variant="mono" tone={tone ?? 'primary'}>{value}</Text>
    </View>
  );
}

/** Live GPU/RAM/queue status: WebSocket telemetry at 1 Hz, REST as a fallback. */
export function TelemetryCard() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const live = useSession((s) => s.telemetry);
  const online = useSession((s) => s.connection === 'online');
  const info = useQuery({ queryKey: qk.system, queryFn: () => api.systemInfo(), refetchInterval: online ? 30_000 : 5_000 });
  const gpu: Gpu | undefined = live?.gpu ?? info.data?.gpu;
  const mem: Memory | undefined = live?.memory ?? info.data?.memory;
  const queue: QueueSummary | undefined = live?.queue ?? info.data?.queue;
  const worker: WorkerStatus | undefined = live?.worker ?? info.data?.worker;
  const comfyOk = info.data?.inference.comfyui.ok;

  if (!gpu || !mem) {
    return <Card><ProgressBar value={null} /></Card>;
  }
  const vram = gpu.mem_used_mb != null && gpu.mem_total_mb ? gpu.mem_used_mb / gpu.mem_total_mb : null;
  const hot = (gpu.temperature_c ?? 0) >= 83;
  return (
    <Card style={{ gap: 14 }}>
      <Row style={{ justifyContent: 'space-between' }}>
        <Row gap={8} style={{ flex: 1 }}>
          <Icon name="bolt" size={16} color={worker?.current_job ? c.accent : c.textTertiary} />
          <Text variant="bodyStrong" numberOfLines={1} style={{ flex: 1 }}>{gpu.name ?? t('home.gpu')}</Text>
        </Row>
        <Text variant="caption" tone="secondary">
          {worker?.models_resident && worker.last_model ? t('home.resident', { model: worker.last_model }) : t('home.notResident')}
        </Text>
      </Row>
      <View style={{ gap: 6 }}>
        <Row style={{ justifyContent: 'space-between' }}>
          <Text variant="caption" tone="secondary">{t('home.vram')}</Text>
          <Text variant="mono" tone="secondary">{formatMemory(gpu.mem_used_mb, gpu.mem_total_mb)}</Text>
        </Row>
        <ProgressBar value={vram} tone="signal" />
      </View>
      <Row gap={12}>
        <Stat label={t('home.util')} value={gpu.util_percent != null ? `${gpu.util_percent}%` : '–'} />
        <Stat label={t('home.temp')} value={gpu.temperature_c != null ? `${gpu.temperature_c}°C` : '–'} tone={hot ? 'warning' : undefined} />
        <Stat label={t('home.power')} value={gpu.power_w != null ? `${Math.round(gpu.power_w)} W` : '–'} />
        <Stat label={t('home.ram')} value={`${Math.round(mem.percent)}%`} />
      </Row>
      {worker && !worker.online ? <Text variant="caption" tone="danger">{t('home.workerOffline')}</Text>
        : comfyOk === false ? <Text variant="caption" tone="warning">{t('home.comfyDown')}</Text> : null}
      {queue ? (
        <Row style={{ justifyContent: 'space-between' }}>
          <Text variant="caption" tone="secondary">
            {queue.paused ? t('home.paused') : queue.queued ? t('home.queued', { count: queue.queued }) : queue.running ? t('home.active') : t('home.idle')}
          </Text>
          {queue.paused ? <Button compact variant="secondary" title={t('home.resume')} onPress={() => void api.resumeQueue()} /> : null}
        </Row>
      ) : null}
    </Card>
  );
}
