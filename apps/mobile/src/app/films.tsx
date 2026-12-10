import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { RefreshControl, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Film } from '@las/types';

import { AuthImage } from '@/components/AuthImage';
import { Icon } from '@/components/Icon';
import { Button, Card, EmptyState, ProgressBar, Row, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { qk } from '@/lib/queryClient';
import { FILM_ACTIVE } from '@/state/film';
import { useTheme } from '@/theme';

/** The picture that stands for a film: the finished film, else its first scene frame, else its first cast picture. */
function filmCover(f: Film): string | null {
  return f.final_media_id ?? f.scenes.find((s) => s.frame_media_id)?.frame_media_id ?? f.cast.find((c) => c.ref_media_id)?.ref_media_id ?? null;
}

function FilmRow({ film }: { film: Film }) {
  const { t } = useTranslation();
  const { c, radii } = useTheme();
  const cover = filmCover(film);
  const active = FILM_ACTIVE.includes(film.status);
  const tone = film.status === 'failed' ? 'danger' : film.status === 'completed' ? 'success' : 'secondary';
  return (
    <Card onPress={() => router.push({ pathname: '/film/[id]', params: { id: film.id } })} accessibilityLabel={film.title || t('film.untitled')}
      style={{ padding: 10 }}>
      <Row gap={12}>
        <View style={{ width: 104, aspectRatio: 16 / 9, borderRadius: radii.sm, overflow: 'hidden', backgroundColor: c.surfaceRaised,
          alignItems: 'center', justifyContent: 'center' }}>
          {cover ? <AuthImage path={`/api/v1/media/${cover}/thumbnail`} cacheKey={`${cover}-thumb`} style={{ width: '100%', height: '100%' }} contentFit="cover" />
            : <Icon name="video" size={22} color={c.textTertiary} />}
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <Text variant="bodyStrong" numberOfLines={1}>{film.title || t('film.untitled')}</Text>
          <Text variant="caption" tone={tone}>
            {t(`film.status.${film.status}`)} · {t('film.sceneCount', { count: film.scenes.length || film.scene_count })}
          </Text>
          {active ? <ProgressBar value={film.progress.total ? film.progress.done / film.progress.total : null} height={4} /> : null}
        </View>
      </Row>
    </Card>
  );
}

export default function Films() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const q = useQuery({
    queryKey: qk.films, queryFn: () => api.films(),
    refetchInterval: (query) => (query.state.data?.items.some((f) => FILM_ACTIVE.includes(f.status)) ? 3000 : false),
  });
  const items = q.data?.items ?? [];
  return (
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32, gap: 12 }}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} />}>
      <Button icon="plus" title={t('film.new')} onPress={() => router.push('/film/new')} />
      {q.isError ? <EmptyState icon="warning" title={errorMessage(q.error)} /> : null}
      {!q.isLoading && !items.length && !q.isError ? <EmptyState icon="video" title={t('film.empty')} body={t('film.intro')} /> : null}
      {items.map((f) => <FilmRow key={f.id} film={f} />)}
    </ScrollView>
  );
}
