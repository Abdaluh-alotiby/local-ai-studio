import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator, Alert, RefreshControl, ScrollView, View, useWindowDimensions,
  type NativeScrollEvent, type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Media } from '@las/types';

import { MediaTile } from '@/components/MediaTile';
import { Screen } from '@/components/Screen';
import { Button, Chip, EmptyState, Field, Row, Skeleton, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { restoreMedia } from '@/lib/media';
import { queryClient, qk } from '@/lib/queryClient';
import { useFilmDraft } from '@/state/film';
import { toast } from '@/state/toast';
import { useTheme } from '@/theme';

type Filter = 'all' | 'images' | 'videos' | 'favorites' | 'uploads' | 'trash';
const GAP = 8;

/** Greedy two-column masonry: each tile goes to the shorter column. */
function columns(items: Media[], colW: number): [Media[], Media[]] {
  const cols: [Media[], Media[]] = [[], []];
  const heights = [0, 0];
  for (const m of items) {
    const r = m.width && m.height ? Math.min(2, Math.max(0.5, m.height / m.width)) : 1;
    const i = heights[0]! <= heights[1]! ? 0 : 1;
    cols[i]!.push(m);
    heights[i]! += r * colW + GAP;
  }
  return cols;
}

export default function Gallery() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const params = useLocalSearchParams<{ pick?: string }>();
  // Pick mode: choose an image for Create (?pick=image|video) or for a Change clothes slot (?pick=person|clothes).
  // Or for a film's character or place photo (?pick=film:<character key>|film:place).
  const pick = params.pick === 'image' || params.pick === 'video' || params.pick === 'edit-video' || params.pick === 'person' || params.pick === 'clothes'
    || params.pick?.startsWith('film:') ? params.pick : null;
  const back = pick === 'person' || pick === 'clothes' ? '/tryon' : pick?.startsWith('film:') ? '/film/new' : '/create';

  const [filter, setFilter] = useState<Filter>('all');
  const [collectionId, setCollectionId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => { const h = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(h); }, [search]);

  const filters = useMemo(() => {
    if (pick) return { kind: pick === 'edit-video' ? 'video' as const : 'image' as const,
      role: 'all' as const, q: q || undefined, limit: 40 };
    if (filter === 'trash') return { role: 'all' as const, trashed: true, q: q || undefined, limit: 40 };
    return {
      kind: filter === 'images' ? 'image' as const : filter === 'videos' ? 'video' as const : undefined,
      role: filter === 'uploads' ? 'input' as const : 'output' as const,
      favorite: filter === 'favorites' ? true : undefined,
      collection_id: collectionId ?? undefined, q: q || undefined, limit: 40,
    };
  }, [filter, collectionId, q, pick]);

  const list = useInfiniteQuery({
    queryKey: qk.media(filters),
    queryFn: ({ pageParam }) => api.media({ ...filters, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const collections = useQuery({ queryKey: qk.collections, queryFn: () => api.collections(), enabled: !pick });
  const trash = filter === 'trash' && !pick;
  const items = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const colW = (width - 32 - GAP) / 2;
  const [left, right] = useMemo(() => columns(items, colW), [items, colW]);

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
    if (layoutMeasurement.height + contentOffset.y > contentSize.height - 800 && list.hasNextPage && !list.isFetchingNextPage) {
      void list.fetchNextPage();
    }
  };

  const toggle = (id: string) => {
    haptics.tap();
    const next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    setSelected(next);
    if (!next.size) setSelecting(false);
  };
  const open = (m: Media) => {
    if (pick) {
      router.setParams({ pick: '' }); // the tab keeps its params; leave pick mode before switching back
      if (back === '/film/new') {
        useFilmDraft.getState().setPhoto(pick.slice('film:'.length), m);
        router.dismissTo('/film/new'); // back to the open form, not a second copy of it
      } else if (back === '/tryon') router.dismissTo({ pathname: '/tryon', params: { [pick]: m.id } });
      else router.navigate({ pathname: '/create', params: { input: m.id, mode: pick === 'edit-video' ? 'video' : pick,
        ...(pick === 'edit-video' ? { edit: 'video' } : {}) } });
      return;
    }
    if (selecting) { toggle(m.id); return; }
    if (trash) { setSelecting(true); toggle(m.id); return; } // in the trash a tap selects: there is no viewer
    router.push({ pathname: '/media/[id]', params: { id: m.id } });
  };
  const stopSelecting = () => { setSelecting(false); setSelected(new Set()); };

  const deleteSelected = () => {
    const ids = [...selected];
    Alert.alert(t('gallery.deleteConfirm', { count: ids.length }), t('gallery.deleteHint'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('common.delete'), style: 'destructive', onPress: async () => {
        try {
          const r = await api.batchDelete(ids);
          haptics.success();
          toast(t('gallery.deleted', { count: r.deleted.length }), 'success', { label: t('common.undo'), onPress: () => void restoreMedia(r.deleted, t) });
          stopSelecting();
          await queryClient.invalidateQueries({ queryKey: ['media'] });
          await queryClient.invalidateQueries({ queryKey: qk.collections });
        } catch (e) { toast(errorMessage(e), 'error'); }
      } },
    ]);
  };

  const deleteCollection = (id: string, name: string) => {
    Alert.alert(t('gallery.deleteCollection'), name, [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('common.delete'), style: 'destructive', onPress: async () => {
        try {
          await api.deleteCollection(id);
          if (collectionId === id) setCollectionId(null);
          await queryClient.invalidateQueries({ queryKey: qk.collections });
        } catch (e) { toast(errorMessage(e), 'error'); }
      } },
    ]);
  };

  const filterChips: [Filter, string][] = [
    ['all', t('gallery.all')], ['images', t('gallery.images')], ['videos', t('gallery.videos')],
    ['favorites', t('gallery.favorites')], ['uploads', t('gallery.uploads')], ['trash', t('gallery.trash')],
  ];
  const restoreSelected = async () => {
    await restoreMedia([...selected], t);
    stopSelecting();
  };
  /** Delete permanently: out of the studio for good; Windows keeps the files in the PC's Recycle Bin. */
  const purgeSelected = () => {
    const ids = [...selected];
    Alert.alert(t('gallery.purgeConfirm', { count: ids.length }), t('gallery.purgeHint'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('gallery.purge'), style: 'destructive', onPress: async () => {
        try {
          const r = await api.purgeMedia(ids);
          haptics.success();
          if (r.purged.length) toast(t('gallery.purged', { count: r.purged.length }), 'success');
          if (r.skipped.length) toast(t('gallery.purgeSkipped', { count: r.skipped.length }), 'error');
          stopSelecting();
          await queryClient.invalidateQueries({ queryKey: ['media'] });
          await queryClient.invalidateQueries({ queryKey: qk.collections });
        } catch (e) { toast(errorMessage(e), 'error'); }
      } },
    ]);
  };

  return (
    <Screen
      title={pick ? t('create.fromGallery') : t('tabs.gallery')}
      scroll={false}
      banner={!pick}
      right={pick ? <Button compact variant="ghost" title={t('common.cancel')}
        onPress={() => { router.setParams({ pick: '' }); router.navigate(back); }} />
        : items.length ? <Button compact variant="ghost" title={selecting ? t('common.done') : t('common.select')}
          onPress={() => (selecting ? stopSelecting() : setSelecting(true))} /> : undefined}
    >
      <View style={{ paddingHorizontal: 16, gap: 10, paddingBottom: 10 }}>
        <Field value={search} onChangeText={setSearch} placeholder={t('gallery.search')} returnKeyType="search"
          accessibilityLabel={t('gallery.search')} clearButtonMode="while-editing" />
        {!pick ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {filterChips.map(([f, label]) => <Chip key={f} label={label} icon={f === 'trash' ? 'trash' : undefined}
              selected={filter === f && !collectionId}
              onPress={() => { setFilter(f); setCollectionId(null); stopSelecting(); }} />)}
            {collections.data?.items.map((col) => (
              <Chip key={col.id} icon="folder" label={`${col.name} · ${col.count}`} selected={collectionId === col.id}
                onPress={() => { setCollectionId(col.id); setFilter('all'); }} />
            ))}
          </ScrollView>
        ) : null}
        {collectionId ? (
          <Button compact variant="ghost" icon="trash" title={t('gallery.deleteCollection')}
            onPress={() => { const col = collections.data?.items.find((x) => x.id === collectionId); if (col) deleteCollection(col.id, col.name); }} />
        ) : null}
      </View>

      <ScrollView
        onScroll={onScroll} scrollEventThrottle={200}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + (selecting ? 96 : 24) }}
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={c.textSecondary} onRefresh={async () => {
          setRefreshing(true); await list.refetch(); await collections.refetch(); setRefreshing(false);
        }} />}
      >
        {list.isLoading ? (
          <Row gap={GAP} style={{ alignItems: 'flex-start' }}>
            <View style={{ flex: 1, gap: GAP }}>{[1, 1.3, 0.8].map((r, i) => <Skeleton key={i} style={{ height: colW * r }} />)}</View>
            <View style={{ flex: 1, gap: GAP }}>{[0.8, 1, 1.2].map((r, i) => <Skeleton key={i} style={{ height: colW * r }} />)}</View>
          </Row>
        ) : list.isError ? (
          <EmptyState icon="warning" title={errorMessage(list.error)} action={<Button title={t('common.retry')} onPress={() => void list.refetch()} />} />
        ) : !items.length ? (
          trash && !q ? <EmptyState icon="trash" title={t('gallery.trashEmpty')} body={t('gallery.trashEmptyHint')} />
            : <EmptyState icon="gallery" title={q ? t('gallery.noResults') : t('gallery.emptyTitle')} body={q ? undefined : t('gallery.emptyHint')} />
        ) : (
          <Row gap={GAP} style={{ alignItems: 'flex-start' }}>
            {[left, right].map((col, ci) => (
              <View key={ci} style={{ gap: GAP, width: colW }}>
                {col.map((m) => (
                  <MediaTile key={m.id} media={m} width={colW} onPress={() => open(m)} selecting={selecting} selected={selected.has(m.id)}
                    onLongPress={pick ? undefined : () => { if (!selecting) { setSelecting(true); toggle(m.id); } }} />
                ))}
              </View>
            ))}
          </Row>
        )}
        {list.isFetchingNextPage ? <ActivityIndicator style={{ marginTop: 16 }} color={c.textSecondary} /> : null}
      </ScrollView>

      {selecting ? (
        <View style={{ position: 'absolute', left: 16, right: 16, bottom: insets.bottom + 12, flexDirection: 'row', gap: 8,
          backgroundColor: c.surfaceRaised, borderRadius: 18, padding: 8, borderWidth: 1, borderColor: c.border }}>
          <Text variant="label" style={{ alignSelf: 'center', paddingHorizontal: 8, flex: 1 }}>{t('common.selected', { count: selected.size })}</Text>
          {trash ? (
            <>
              <Button compact icon="restore" title={t('gallery.restore')} disabled={!selected.size} onPress={() => void restoreSelected()} />
              <Button compact variant="danger" icon="trash" title={t('gallery.purge')} disabled={!selected.size} onPress={purgeSelected} />
            </>
          ) : (
            <>
              <Button compact variant="secondary" icon="folder" title={t('gallery.addTo')} disabled={!selected.size}
                onPress={() => router.push({ pathname: '/collect', params: { ids: [...selected].join(',') } })} />
              <Button compact variant="danger" icon="trash" title={t('common.delete')} disabled={!selected.size} onPress={deleteSelected} />
            </>
          )}
        </View>
      ) : null}
    </Screen>
  );
}
