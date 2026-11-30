import { useQuery } from '@tanstack/react-query';
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, RefreshControl, ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Card, Divider, EmptyState, ListItem, Skeleton, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { queryClient, qk } from '@/lib/queryClient';
import { useSession } from '@/state/session';
import { toast } from '@/state/toast';
import { useTheme } from '@/theme';

export default function Devices() {
  const { t, i18n } = useTranslation();
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const forget = useSession((s) => s.forget);
  const q = useQuery({ queryKey: qk.devices, queryFn: () => api.devices() });
  const active = (q.data?.items ?? []).filter((d) => !d.revoked);

  const revoke = (id: string, name: string, current: boolean) => {
    Alert.alert(t('settings.revokeConfirm', { name }), current ? t('settings.forgetConfirm') : undefined, [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('settings.revoke'), style: 'destructive', onPress: async () => {
        try {
          if (current) { await forget(); queryClient.clear(); return; }
          await api.revoke(id);
          toast(t('settings.revoked'), 'success');
          await queryClient.invalidateQueries({ queryKey: qk.devices });
        } catch (e) { toast(errorMessage(e), 'error'); }
      } },
    ]);
  };

  return (
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32, gap: 12 }}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} tintColor={c.textSecondary} />}>
      {q.isLoading ? <Skeleton style={{ height: 160 }} />
        : q.isError ? <EmptyState icon="warning" title={errorMessage(q.error)} action={<Button title={t('common.retry')} onPress={() => void q.refetch()} />} />
        : (
          <Card style={{ paddingVertical: 4 }}>
            {active.map((d, i) => (
              <Fragment key={d.id}>
                {i > 0 ? <Divider /> : null}
                <ListItem
                  icon={d.platform === 'desktop' ? 'server' : 'phone'}
                  title={d.current ? `${d.name} · ${t('settings.thisDevice')}` : d.name}
                  subtitle={d.last_seen_at ? t('settings.lastSeen', { time: new Date(d.last_seen_at).toLocaleString(i18n.language) }) : d.platform}
                  right={<Button compact variant="ghost" title={t('settings.revoke')} onPress={() => revoke(d.id, d.name, d.current)} />}
                />
              </Fragment>
            ))}
          </Card>
        )}
      <Text variant="caption" tone="tertiary">{t('pair.subtitle')}</Text>
    </ScrollView>
  );
}
