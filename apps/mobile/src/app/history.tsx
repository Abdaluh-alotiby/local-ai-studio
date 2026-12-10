import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, FlatList, RefreshControl, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { JobCard } from '@/components/JobCard';
import { Button, Chip, EmptyState, Skeleton } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { useTheme } from '@/theme';

type Filter = 'all' | 'active' | 'completed' | 'failed';
const STATUS: Record<Filter, string | undefined> = {
  all: undefined, active: 'queued,preparing,loading_model,encoding,generating,decoding,post_processing,saving', completed: 'completed', failed: 'failed,cancelled,interrupted',
};

export default function History() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const [filter, setFilter] = useState<Filter>('all');
  const q = useInfiniteQuery({
    queryKey: ['jobs', 'history', filter],
    queryFn: ({ pageParam }) => api.jobs({ status: STATUS[filter], limit: 30, before: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <View style={{ flex: 1 }}>
      <View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, padding: 16, paddingBottom: 8 }}>
          {(Object.keys(STATUS) as Filter[]).map((f) => (
            <Chip key={f} label={t(`job.filters.${f}`)} selected={filter === f} onPress={() => setFilter(f)} />
          ))}
        </ScrollView>
      </View>
      {q.isLoading ? <View style={{ padding: 16, gap: 12 }}>{[0, 1, 2].map((i) => <Skeleton key={i} style={{ height: 88 }} />)}</View>
        : q.isError ? <EmptyState icon="warning" title={errorMessage(q.error)} action={<Button title={t('common.retry')} onPress={() => void q.refetch()} />} />
        : (
          <FlatList
            data={items}
            keyExtractor={(j) => j.id}
            renderItem={({ item }) => <JobCard job={item} deletable />}
            contentContainerStyle={{ padding: 16, paddingTop: 8, gap: 12, paddingBottom: insets.bottom + 32 }}
            onEndReached={() => { if (q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage(); }}
            onEndReachedThreshold={0.5}
            refreshControl={<RefreshControl refreshing={q.isRefetching && !q.isFetchingNextPage} onRefresh={() => void q.refetch()} tintColor={c.textSecondary} />}
            ListEmptyComponent={<EmptyState icon="queue" title={t('job.historyEmpty')} />}
            ListFooterComponent={q.isFetchingNextPage ? <ActivityIndicator color={c.textSecondary} /> : undefined}
          />
        )}
    </View>
  );
}
