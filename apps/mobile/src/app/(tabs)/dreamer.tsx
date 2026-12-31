import { useMutation, useQuery } from '@tanstack/react-query';
import { router, useIsFocused } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { FlatList, View } from 'react-native';

import { Icon } from '@/components/Icon';
import { Screen } from '@/components/Screen';
import { Banner, Button, Card, EmptyState, Row, Skeleton, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { useSession } from '@/state/session';
import { useTheme } from '@/theme';

export default function DreamerTab() {
  return useIsFocused() ? <SavedChats /> : null;
}

function SavedChats() {
  const { t, i18n } = useTranslation();
  const { c, radii } = useTheme();
  const server = useSession((state) => state.server?.active);
  const history = useQuery({
    queryKey: ['dreamer', 'conversations', server, api.deviceId],
    queryFn: () => api.dreamerConversations(),
    gcTime: 0,
    staleTime: 'static',
  });
  const open = (id: string) => router.push({ pathname: '/dreamer/[id]', params: { id } });
  const create = useMutation({ mutationFn: () => api.createDreamerConversation() });

  return (
    <Screen title={t('dreamer.title')} scroll={false} right={
      <Button title={t('dreamer.newChat')} icon="plus" compact loading={create.isPending}
        onPress={() => create.mutate(undefined, { onSuccess: (item) => open(item.id) })} />
    }>
      {create.isError ? <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
        <Banner tone="danger" title={errorMessage(create.error)} />
      </View> : null}
      {history.isLoading ? <View style={{ padding: 16, gap: 10 }}>
        {[0, 1, 2].map((item) => <Skeleton key={item} style={{ height: 62 }} />)}
      </View> : history.isError && !history.data ? (
        <EmptyState icon="warning" title={t('dreamer.historyError')} body={errorMessage(history.error)}
          action={<Button compact title={t('common.retry')} onPress={() => void history.refetch()} />} />
      ) : (
        <FlatList
          data={history.data?.items ?? []}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ padding: 16, paddingBottom: 32, gap: 10 }}
          onRefresh={() => void history.refetch()}
          refreshing={history.isRefetching}
          ListEmptyComponent={
            <EmptyState icon="dreamer" title={t('dreamer.historyEmpty')} body={t('dreamer.historyEmptyHint')} />
          }
          renderItem={({ item }) => {
            const title = item.title || t('dreamer.untitled');
            return (
              <Card onPress={() => open(item.id)} accessibilityLabel={title} style={{ padding: 12 }}>
                <Row gap={12}>
                  <View style={{ width: 38, height: 38, borderRadius: radii.md, backgroundColor: c.accentSoft,
                    alignItems: 'center', justifyContent: 'center' }}>
                    <Icon name="dreamer" size={20} color={c.accent} />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text variant="bodyStrong" numberOfLines={1}>{title}</Text>
                    <Text variant="caption" tone="secondary">
                      {new Date(item.updated_at).toLocaleDateString(i18n.resolvedLanguage, {
                        year: 'numeric', month: 'short', day: 'numeric',
                      })}
                    </Text>
                  </View>
                  <Icon name="chevron" size={15} color={c.textTertiary} />
                </Row>
              </Card>
            );
          }}
        />
      )}
    </Screen>
  );
}
