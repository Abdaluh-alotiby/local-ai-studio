import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, View } from 'react-native';
import type { Persona } from '@las/types';

import { AuthImage } from '@/components/AuthImage';
import { Icon } from '@/components/Icon';
import { Screen } from '@/components/Screen';
import { Button, Card, EmptyState, Row, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { qk } from '@/lib/queryClient';
import { personaBusy, personaCover } from '@/state/persona';
import { useTheme } from '@/theme';

function PersonaRow({ p }: { p: Persona }) {
  const { t } = useTranslation();
  const { c, radii } = useTheme();
  const cover = personaCover(p);
  const done = p.shots.filter((s) => s.status === 'done').length;
  const tone = p.status === 'failed' ? 'danger' : p.status === 'ready' ? 'success' : p.status === 'choose' ? 'accent' : 'secondary';
  return (
    <Card onPress={() => router.push({ pathname: '/persona/[id]', params: { id: p.id } })} accessibilityLabel={p.name} style={{ padding: 10 }}>
      <Row gap={12}>
        <View style={{ width: 64, height: 64, borderRadius: radii.md, overflow: 'hidden', backgroundColor: c.surfaceRaised,
          alignItems: 'center', justifyContent: 'center' }}>
          {cover ? <AuthImage path={`/api/v1/media/${cover}/thumbnail`} cacheKey={`${cover}-thumb`} style={{ width: '100%', height: '100%' }} contentFit="cover" />
            : <Icon name="person" size={24} color={c.textTertiary} />}
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <Row gap={6}>
            <Text variant="bodyStrong" numberOfLines={1} style={{ flexShrink: 1 }}>{p.name}</Text>
            <Text variant="caption" tone={p.mode === 'safe' ? 'signal' : 'tertiary'}>· {t(`persona.mode.${p.mode}`)}</Text>
          </Row>
          <Row gap={6}>
            {personaBusy(p) ? <ActivityIndicator size="small" color={c.textSecondary} /> : null}
            <Text variant="caption" tone={tone}>
              {t(`persona.status.${p.status}`)}{done ? ` · ${done}` : ''}
            </Text>
          </Row>
        </View>
        <Icon name="chevron" size={18} color={c.textTertiary} />
      </Row>
    </Card>
  );
}

export default function PersonaTab() {
  const { t } = useTranslation();
  const [refreshing, setRefreshing] = useState(false);
  const q = useQuery({
    queryKey: qk.personas, queryFn: () => api.personas(),
    refetchInterval: (query) => (query.state.data?.items.some(personaBusy) ? 4000 : false),
  });
  const items = q.data?.items ?? [];
  return (
    <Screen title={t('persona.title')} refreshing={refreshing}
      onRefresh={async () => { setRefreshing(true); await q.refetch(); setRefreshing(false); }}>
      <View style={{ gap: 12 }}>
        <Button icon="plus" title={t('persona.new')} onPress={() => router.push('/persona/new')} />
        {q.isError ? <EmptyState icon="warning" title={errorMessage(q.error)} /> : null}
        {!q.isLoading && !items.length && !q.isError ? <EmptyState icon="person" title={t('persona.empty')} body={t('persona.intro')} /> : null}
        {items.map((p) => <PersonaRow key={p.id} p={p} />)}
      </View>
    </Screen>
  );
}
