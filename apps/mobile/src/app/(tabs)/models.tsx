import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { formatBytes } from '@las/core';
import type { Model } from '@las/types';

import { ModelActions } from '@/components/ModelActions';
import { Screen } from '@/components/Screen';
import { Icon } from '@/components/Icon';
import { Button, Card, EmptyState, Row, Section, Skeleton, Text, Touchable } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { qk } from '@/lib/queryClient';
import { isDownloadActive, useDownloads } from '@/state/downloads';
import { useTheme } from '@/theme';

function Badge({ label, tone }: { label: string; tone: 'accent' | 'signal' | 'neutral' }) {
  const { c, radii } = useTheme();
  const bg = tone === 'accent' ? c.accentSoft : tone === 'signal' ? c.signalSoft : c.surfaceRaised;
  const fg = tone === 'accent' ? c.accent : tone === 'signal' ? c.signal : c.textSecondary;
  return (
    <View style={{ backgroundColor: bg, borderRadius: radii.pill, paddingHorizontal: 8, paddingVertical: 2 }}>
      <Text variant="caption" style={{ color: fg }}>{label}</Text>
    </View>
  );
}

function ModelCard({ m }: { m: Model }) {
  const { t, i18n } = useTranslation();
  const { c } = useTheme();
  return (
    <Card style={{ gap: 10 }}>
      {/* Only the header navigates: the actions below are buttons of their own and must not nest in one. */}
      <Touchable accessibilityRole="button" accessibilityLabel={m.name} scale={0.99}
        onPress={() => router.push({ pathname: '/model/[id]', params: { id: m.id } })} style={{ gap: 4 }}>
        <Row style={{ flexWrap: 'wrap' }}>
          <Text variant="heading" style={{ flexShrink: 1 }}>{m.name}</Text>
          {m.is_default ? <Badge label={t('models.default')} tone="accent" /> : null}
          {m.resident ? <Badge label={t('models.resident')} tone="signal" /> : null}
          {m.installed ? <Badge label={t('models.installed')} tone="neutral" /> : null}
          <View style={{ flex: 1 }} />
          <Icon name="chevron" size={16} color={c.textTertiary} />
        </Row>
        <Text variant="caption" tone="secondary" numberOfLines={2}>{m.description}</Text>
        <Text variant="caption" tone="tertiary">
          {[m.provider, m.quantization, formatBytes(m.download_bytes, i18n.language), m.license].filter(Boolean).join(' · ')}
        </Text>
      </Touchable>
      <ModelActions model={m} />
    </Card>
  );
}

export default function Models() {
  const { t } = useTranslation();
  const anyActive = useDownloads((s) => Object.values(s.byModel).some(isDownloadActive));
  const q = useQuery({ queryKey: qk.models, queryFn: () => api.models(), refetchInterval: anyActive ? 15_000 : false });
  const [refreshing, setRefreshing] = useState(false);
  const items = q.data?.items ?? [];
  const groups: [string, Model[]][] = [
    [t('models.imageModels'), items.filter((m) => m.kind === 'image')],
    [t('models.videoModels'), items.filter((m) => m.kind === 'video')],
  ];
  return (
    <Screen title={t('tabs.models')} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await q.refetch(); setRefreshing(false); }}>
      {q.isLoading ? [0, 1, 2].map((i) => <Skeleton key={i} style={{ height: 140 }} />)
        : q.isError ? <EmptyState icon="warning" title={errorMessage(q.error)} action={<Button title={t('common.retry')} onPress={() => void q.refetch()} />} />
        : groups.map(([title, list]) => list.length ? (
          <Section key={title} title={title}>
            {list.map((m) => <ModelCard key={m.id} m={m} />)}
          </Section>
        ) : null)}
    </Screen>
  );
}
