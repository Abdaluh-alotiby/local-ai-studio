import { useQuery } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useTranslation } from 'react-i18next';
import { Alert, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatBytes, formatDuration } from '@las/core';

import { Icon } from '@/components/Icon';
import { ModelActions } from '@/components/ModelActions';
import { Button, Card, Divider, EmptyState, ListItem, ProgressBar, Row, Section, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { queryClient, qk } from '@/lib/queryClient';
import { toast } from '@/state/toast';
import { useTheme } from '@/theme';

export default function ModelDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, i18n } = useTranslation();
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const q = useQuery({ queryKey: qk.model(id), queryFn: () => api.model(id) });
  const bench = useQuery({ queryKey: qk.benchmarks(id), queryFn: () => api.benchmarks(id) });
  const m = q.data;

  if (!m) {
    return q.isError ? <EmptyState icon="warning" title={errorMessage(q.error)} /> : <View style={{ padding: 16 }}><ProgressBar value={null} /></View>;
  }

  const remove = () => {
    Alert.alert(t('models.removeConfirm', { name: m.name }), undefined, [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('models.remove'), style: 'destructive', onPress: async () => {
        try {
          await api.removeModel(m.id);
          await queryClient.invalidateQueries({ queryKey: qk.models });
          router.back();
        } catch (e) { toast(errorMessage(e), 'error'); }
      } },
    ]);
  };

  const fileTone = (s: string) => (s === 'verified' ? c.success : s === 'missing' ? c.textTertiary : c.warning);
  const caps = m.capabilities;

  return (
    <>
      <Stack.Screen options={{ title: m.name }} />
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32, gap: 24 }}>
        <View style={{ gap: 8 }}>
          <Text variant="title">{m.name}</Text>
          <Text variant="body" tone="secondary">{m.description}</Text>
        </View>
        <Card><ModelActions model={m} /></Card>

        <Section>
          <Card style={{ paddingVertical: 4 }}>
            <ListItem title={t('models.provider')} right={<Text variant="body" tone="secondary">{m.provider}</Text>} />
            <Divider />
            <ListItem title={t('models.version')} right={<Text variant="mono" tone="secondary">{m.version}</Text>} />
            <Divider />
            <ListItem title={t('models.quantization')} right={<Text variant="body" tone="secondary">{m.quantization}</Text>} />
            <Divider />
            <ListItem title={t('media.size')} right={<Text variant="mono" tone="secondary">{formatBytes(m.download_bytes, i18n.language)}</Text>} />
            <Divider />
            <ListItem title={t('models.license')} subtitle={m.license} onPress={m.license_url ? () => void WebBrowser.openBrowserAsync(m.license_url) : undefined} />
          </Card>
        </Section>

        {caps ? (
          <Section title={t('models.capabilities')}>
            <Card style={{ gap: 10 }}>
              {Object.keys(caps.tasks).map((task) => (
                <Row key={task}><Icon name="check" size={14} color={c.success} />
                  <Text variant="body">{t(`models.tasks.${task}` as 'models.tasks.text_to_image')}</Text></Row>
              ))}
              <Divider />
              {Object.entries(caps.presets).map(([p, v]) => (
                <Row key={p} style={{ justifyContent: 'space-between' }}>
                  <Text variant="label">{t(`create.presets.${p}` as 'create.presets.draft', { defaultValue: p })}</Text>
                  <Text variant="mono" tone="secondary">{Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k} ${String(x)}`).join(' · ')}</Text>
                </Row>
              ))}
              {caps.features.camera_control === 'prompt_only' ? <Text variant="caption" tone="tertiary">{t('create.motionHint')}</Text> : null}
            </Card>
          </Section>
        ) : null}

        <Section title={t('models.benchmarks')}>
          <Card style={{ gap: 10 }}>
            {bench.data?.items.length ? bench.data.items.filter((b) => b.ok).slice(0, 12).map((b, i) => (
              <Row key={`${b.case}-${i}`} style={{ justifyContent: 'space-between' }}>
                <View style={{ flex: 1 }}>
                  <Text variant="label">{b.case}</Text>
                  <Text variant="caption" tone="tertiary">
                    {[b.preset, b.start_state === 'warm' ? t('models.warm') : t('models.cold'),
                      b.timestamp ? new Date(b.timestamp).toLocaleDateString(i18n.language) : null].filter(Boolean).join(' · ')}
                  </Text>
                </View>
                <Text variant="mono" tone="signal">{formatDuration(b.total_s)}</Text>
              </Row>
            )) : <Text variant="caption" tone="tertiary">{t('models.noBenchmarks')}</Text>}
          </Card>
        </Section>

        {m.files?.length ? (
          <Section title={t('models.files')}>
            <Card style={{ gap: 10 }}>
              {m.files.map((f) => (
                <Row key={f.name} style={{ alignItems: 'flex-start' }}>
                  <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: fileTone(f.status), marginTop: 6 }} />
                  <View style={{ flex: 1 }}>
                    <Text variant="caption" numberOfLines={1}>{f.name}</Text>
                    <Text variant="caption" tone="tertiary">
                      {t(`models.fileStatus.${f.status}`)} · {formatBytes(f.bytes, i18n.language)} · {f.source}@{f.revision.slice(0, 7)}
                    </Text>
                  </View>
                </Row>
              ))}
            </Card>
          </Section>
        ) : null}

        {m.installed ? <Button variant="danger" icon="trash" title={t('models.remove')} onPress={remove} /> : null}
      </ScrollView>
    </>
  );
}
