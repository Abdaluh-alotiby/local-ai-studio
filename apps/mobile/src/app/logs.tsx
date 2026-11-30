import { useQuery } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, View, type ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, EmptyState, Row, Segmented, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { qk } from '@/lib/queryClient';
import { toast } from '@/state/toast';
import { useTheme } from '@/theme';

type Source = 'worker' | 'gateway' | 'comfyui';

export default function Logs() {
  const { t } = useTranslation();
  const { c, radii } = useTheme();
  const insets = useSafeAreaInsets();
  const [source, setSource] = useState<Source>('worker');
  const scroller = useRef<ScrollViewInstance>(null);
  const q = useQuery({ queryKey: qk.logs(source), queryFn: () => api.logs(source, 300), refetchInterval: 5_000 });
  const lines = q.data?.lines ?? [];

  return (
    <View style={{ flex: 1, padding: 16, paddingBottom: insets.bottom + 8, gap: 12 }}>
      <Segmented value={source} onChange={setSource} options={(['worker', 'gateway', 'comfyui'] as const).map((s) => ({
        value: s, label: t(`settings.logSources.${s}`),
      }))} />
      <Row style={{ justifyContent: 'flex-end' }}>
        <Button compact variant="ghost" icon="copy" title={t('common.copy')} disabled={!lines.length}
          onPress={() => { void Clipboard.setStringAsync(lines.join('\n')); toast(t('common.copied'), 'success'); }} />
        <Button compact variant="ghost" icon="retry" title={t('common.refresh')} loading={q.isFetching} onPress={() => void q.refetch()} />
      </Row>
      {q.isError ? <EmptyState icon="warning" title={errorMessage(q.error)} />
        : (
          <ScrollView ref={scroller} style={{ flex: 1, backgroundColor: c.surface, borderRadius: radii.md }}
            contentContainerStyle={{ padding: 12 }} onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: false })}>
            {lines.length ? lines.map((l, i) => (
              <Text key={i} variant="mono" selectable style={{ fontSize: 11, lineHeight: 16,
                color: /error|exception|traceback/i.test(l) ? c.danger : /warn/i.test(l) ? c.warning : c.textSecondary }}>{l}</Text>
            )) : <Text variant="caption" tone="tertiary">{q.isLoading ? t('common.loading') : t('settings.noLogs')}</Text>}
          </ScrollView>
        )}
    </View>
  );
}
