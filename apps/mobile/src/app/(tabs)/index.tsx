import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, View } from 'react-native';
import { isTerminal } from '@las/core';

import { Icon } from '@/components/Icon';
import { JobCard } from '@/components/JobCard';
import { MediaTile } from '@/components/MediaTile';
import { Screen } from '@/components/Screen';
import { TelemetryCard } from '@/components/TelemetryCard';
import { Button, EmptyState, Row, Section, Skeleton, Text } from '@/components/ui';
import { api } from '@/lib/api';
import { queryClient, qk } from '@/lib/queryClient';
import { realtime } from '@/lib/realtime';
import { useJobs } from '@/state/jobs';
import { useSession } from '@/state/session';
import { useTheme } from '@/theme';

export default function Home() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const server = useSession((s) => s.server);
  const connection = useSession((s) => s.connection);
  const jobsMap = useJobs((s) => s.jobs);
  const active = useMemo(() => Object.values(jobsMap).filter((j) => !isTerminal(j.status) && j.task !== 'prompt_expand')
    .sort((a, b) => a.created_at.localeCompare(b.created_at)), [jobsMap]);
  const recent = useQuery({ queryKey: qk.media({ home: true }), queryFn: () => api.media({ limit: 12 }) });
  const [refreshing, setRefreshing] = useState(false);

  const refresh = async () => {
    setRefreshing(true);
    await Promise.allSettled([realtime.resync(), queryClient.invalidateQueries()]);
    setRefreshing(false);
  };

  const dot = connection === 'online' ? c.success : connection === 'offline' ? c.danger : c.warning;
  return (
    <Screen
      title={t('tabs.home')}
      onRefresh={refresh}
      refreshing={refreshing}
      right={server ? (
        <Row gap={6} accessible accessibilityLabel={`${server.name}, ${t(`connection.${connection === 'unknown' ? 'connecting' : connection}`)}`}>
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dot }} />
          <Text variant="caption" tone="secondary" numberOfLines={1} style={{ maxWidth: 140 }}>{server.name}</Text>
        </Row>
      ) : undefined}
    >
      <TelemetryCard />

      <Row gap={10}>
        <Button style={{ flex: 1 }} icon="image" title={t('home.newImage')}
          onPress={() => router.push({ pathname: '/create', params: { mode: 'image' } })} />
        <Button style={{ flex: 1 }} variant="secondary" icon="video" title={t('home.newVideo')}
          onPress={() => router.push({ pathname: '/create', params: { mode: 'video' } })} />
      </Row>

      {active.length ? (
        <Section title={t('home.active')}>
          {active.map((j) => <JobCard key={j.id} job={j} />)}
        </Section>
      ) : null}

      <Section title={t('home.recent')} action={recent.data?.items.length ? (
        <Text variant="label" tone="accent" accessibilityRole="link" onPress={() => router.push('/gallery')}>{t('common.seeAll')}</Text>
      ) : undefined}>
        {recent.isLoading ? (
          <Row gap={8}>{[0, 1, 2].map((i) => <Skeleton key={i} style={{ width: 120, height: 150 }} />)}</Row>
        ) : recent.data?.items.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {recent.data.items.map((m) => (
              <MediaTile key={m.id} media={m} width={120}
                onPress={() => router.push({ pathname: '/media/[id]', params: { id: m.id } })} />
            ))}
          </ScrollView>
        ) : (
          <EmptyState icon="sparkles" title={t('home.emptyTitle')} body={t('home.emptyHint')} />
        )}
      </Section>

      <Button variant="ghost" icon="queue" title={t('home.history')} onPress={() => router.push('/history')} />
      <View style={{ alignItems: 'center' }}>
        <Row gap={6}>
          <Icon name="server" size={14} color={c.textTertiary} />
          <Text variant="caption" tone="tertiary">{t('settings.privacy')}</Text>
        </Row>
      </View>
    </Screen>
  );
}
