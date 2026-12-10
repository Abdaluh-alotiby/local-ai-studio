import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatDuration } from '@las/core';
import type { Film, FilmCast, FilmScene, FilmSceneIn } from '@las/types';

import { AuthImage } from '@/components/AuthImage';
import { Icon } from '@/components/Icon';
import { Banner, Button, Card, Field, IconButton, ProgressBar, Row, Section, Stepper, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { qk } from '@/lib/queryClient';
import { FILM_ACTIVE } from '@/state/film';
import { toast } from '@/state/toast';
import { useTheme } from '@/theme';

type StepState = FilmScene['frame_state'];

/** What the director's checks said about a shot: its clip's check once there is one, else its frame's. */
function checkLine(s: FilmScene, t: TFunction): { text: string; bad: boolean } | null {
  const c = s.clip_check ?? s.frame_check;
  if (!c) return null;
  if (!c.checked) return { text: t('film.checkUnread'), bad: false };
  const note = c.note && c.note.trim().toLowerCase() !== 'none' ? c.note : null;
  let text = c.ok ? t('film.checkOk')
    : c.still ? t('film.stillClip') : note ? t('film.checkBad', { note }) : t('film.checkBadPlain');
  if (c.tries > 1) text += ` · ${t('film.checkTries', { n: c.tries })}`;
  return { text, bad: !c.ok };
}
const thumb = (id: string) => `/api/v1/media/${id}/thumbnail`;
const openMedia = (id: string) => router.push({ pathname: '/media/[id]', params: { id } });

/** A picture made for the film, or where it stands while it's being made. */
function Still({ mediaId, state, ratio, play }: { mediaId: string | null; state: StepState; ratio: number; play?: boolean }) {
  const { c, radii } = useTheme();
  const busy = state === 'queued' || state === 'working';
  return (
    <Pressable disabled={!mediaId} onPress={() => mediaId && openMedia(mediaId)} style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}>
      <View style={{ aspectRatio: ratio, borderRadius: radii.md, overflow: 'hidden', backgroundColor: c.surfaceRaised,
        alignItems: 'center', justifyContent: 'center' }}>
        {mediaId ? <AuthImage path={thumb(mediaId)} cacheKey={`${mediaId}-thumb`} style={{ width: '100%', height: '100%' }} contentFit="cover" /> : null}
        {busy ? (
          <View style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: mediaId ? c.overlay : undefined }}>
            <ActivityIndicator color={mediaId ? '#fff' : c.textSecondary} />
          </View>
        ) : state === 'failed' ? <Icon name="warning" size={22} color={c.danger} />
          : !mediaId ? <Icon name="image" size={22} color={c.textTertiary} /> : null}
        {play && mediaId && !busy ? (
          <View style={{ position: 'absolute', width: 52, height: 52, borderRadius: 26, backgroundColor: c.overlay,
            alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="play" size={24} color="#fff" />
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

function CastStrip({ cast }: { cast: FilmCast[] }) {
  const { t } = useTranslation();
  const { c, radii } = useTheme();
  if (!cast.length) return null;
  return (
    <Section title={t('film.cast')}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 12 }}>
        {cast.map((m) => (
          <View key={m.id} style={{ width: m.role === 'place' ? 128 : 72, gap: 4 }}>
            <View style={{ height: 96, borderRadius: radii.md, overflow: 'hidden', backgroundColor: c.surfaceRaised,
              alignItems: 'center', justifyContent: 'center' }}>
              {m.ref_media_id ? (
                <Pressable onPress={() => openMedia(m.ref_media_id!)} style={{ width: '100%', height: '100%' }}>
                  <AuthImage path={thumb(m.ref_media_id)} cacheKey={`${m.ref_media_id}-thumb`} style={{ width: '100%', height: '100%' }} contentFit="cover" />
                </Pressable>
              ) : m.state === 'failed' ? <Icon name="warning" size={20} color={c.danger} />
                : <ActivityIndicator color={c.textSecondary} />}
            </View>
            <Text variant="caption" numberOfLines={1}>{m.role === 'place' ? t('film.place') : m.name}</Text>
          </View>
        ))}
      </ScrollView>
    </Section>
  );
}

/** Scenes as the storyboard has them: each one editable while the film is waiting for review. */
function SceneEditor({ scene, index, start, onChange, onRemove }: {
  scene: FilmSceneIn; index: number; start: number; onChange: (p: Partial<FilmSceneIn>) => void; onRemove?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Card style={{ gap: 10 }}>
      <Row gap={8}>
        <Text variant="bodyStrong" style={{ flex: 1 }}>
          {t('film.scene', { n: index + 1 })} · {formatDuration(start)}–{formatDuration(start + scene.seconds)}
        </Text>
        {onRemove ? <IconButton icon="trash" label={t('film.removeScene')} size={18} tone="danger" onPress={onRemove} /> : null}
      </Row>
      <Field label={t('film.summary')} value={scene.summary ?? ''} multiline maxLength={500} onChangeText={(summary) => onChange({ summary })} />
      <Field label={t('film.firstFrame')} value={scene.first_frame} multiline maxLength={1500}
        style={{ minHeight: 72, textAlignVertical: 'top' }} onChangeText={(first_frame) => onChange({ first_frame })} />
      <Field label={t('film.motion')} value={scene.motion} multiline maxLength={1500}
        style={{ minHeight: 72, textAlignVertical: 'top' }} onChangeText={(motion) => onChange({ motion })} />
      <Stepper label={t('film.sceneLength')} value={scene.seconds} min={2} max={10} step={1}
        onChange={(seconds) => onChange({ seconds })} format={(v) => t('film.seconds', { count: v })} />
    </Card>
  );
}

function SceneCard({ film, scene, index, onRedo }: {
  film: Film; scene: FilmScene; index: number; onRedo: (part: 'frame' | 'video') => void;
}) {
  const { t } = useTranslation();
  const canRedoFrame = film.status === 'frames' || film.status === 'completed';
  const canRedoVideo = film.status === 'completed';
  const showClip = !!scene.clip_media_id || scene.clip_state !== 'waiting';
  const check = checkLine(scene, t);
  return (
    <Card style={{ gap: 10, padding: 12 }}>
      <Text variant="bodyStrong">{t('film.scene', { n: index + 1 })} · {formatDuration(scene.start_s)}–{formatDuration(scene.end_s)}</Text>
      {scene.summary ? <Text variant="body" tone="secondary">{scene.summary}</Text> : null}
      {scene.shot ? <Text variant="caption" tone="tertiary">{scene.shot}</Text> : null}
      {scene.frame_from === 'previous' ? <Text variant="caption" tone="tertiary">{t('film.shotFrom', { n: index })}</Text> : null}
      <Still mediaId={showClip ? scene.clip_media_id ?? scene.frame_media_id : scene.frame_media_id}
        state={showClip ? scene.clip_state : scene.frame_state} ratio={16 / 9} play={!!scene.clip_media_id} />
      <Text variant="caption" tone={scene.frame_state === 'failed' || scene.clip_state === 'failed' ? 'danger' : 'tertiary'}>
        {showClip ? t(`film.clipState.${scene.clip_state}`) : t(`film.frameState.${scene.frame_state}`)}
      </Text>
      {check ? <Text variant="caption" tone={check.bad ? 'danger' : 'tertiary'}>{check.text}</Text> : null}
      {canRedoFrame || canRedoVideo ? (
        <Row gap={8} style={{ flexWrap: 'wrap' }}>
          {canRedoFrame ? <Button compact variant="secondary" icon="retry" title={t('film.redoFrame')} onPress={() => onRedo('frame')} /> : null}
          {canRedoVideo ? <Button compact variant="secondary" icon="retry" title={t('film.redoVideo')} onPress={() => onRedo('video')} /> : null}
        </Row>
      ) : null}
    </Card>
  );
}

const toEditable = (s: FilmScene): FilmSceneIn => ({
  id: s.id, seconds: s.seconds, summary: s.summary, characters: s.characters, first_frame: s.first_frame, motion: s.motion,
});

export default function FilmPage() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const { id } = useLocalSearchParams<{ id: string }>();
  const q = useQuery({
    queryKey: qk.film(id), queryFn: () => api.film(id),
    refetchInterval: (query) => (query.state.data && FILM_ACTIVE.includes(query.state.data.status) ? 2500 : false),
  });
  const film = q.data;
  const [edits, setEdits] = useState<{ board: string; scenes: FilmSceneIn[] } | null>(null);
  const [busy, setBusy] = useState(false);

  // Edits belong to one storyboard: a fresh storyboard (or leaving review) drops them.
  const boardKey = film?.status === 'review' ? film.scenes.map((s) => s.id).join() : '';
  const draft = edits && edits.board === boardKey ? edits.scenes : null;
  const setDraft = (scenes: FilmSceneIn[]) => setEdits({ board: boardKey, scenes });

  const put = (f: Film) => {
    queryClient.setQueryData(qk.film(id), f);
    void queryClient.invalidateQueries({ queryKey: qk.films });
  };
  async function act(run: () => Promise<Film>) {
    setBusy(true);
    try {
      put(await run());
      haptics.success();
    } catch (e) {
      haptics.error();
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  }

  if (q.isLoading) return <ActivityIndicator style={{ marginTop: 48 }} />;
  if (!film) return <Banner tone="danger" title={errorMessage(q.error)} />;

  const active = FILM_ACTIVE.includes(film.status);
  const scenes = draft ?? film.scenes.map(toEditable);
  const edit = (i: number, p: Partial<FilmSceneIn>) => setDraft(scenes.map((s, j) => (j === i ? { ...s, ...p } : s)));
  const total = scenes.reduce((n, s) => n + s.seconds, 0);
  const incomplete = scenes.some((s) => !s.first_frame.trim() || !s.motion.trim());

  const approveBoard = () => act(async () => {
    if (draft) await api.editFilm(film.id, { scenes: draft });
    return api.makeFilmFrames(film.id);
  });
  const redo = (scene: FilmScene, part: 'frame' | 'video') => {
    const go = () => void act(() => api.redoScene(film.id, scene.id, part));
    if (film.status !== 'completed') { go(); return; }
    Alert.alert(t('film.redoConfirm'), t('film.redoConfirmBody'), [
      { text: t('common.cancel'), style: 'cancel' }, { text: t('film.redo'), onPress: go },
    ]);
  };
  const remove = () => Alert.alert(t('film.deleteConfirm'), t('film.deleteHint'), [
    { text: t('common.cancel'), style: 'cancel' },
    { text: t('common.delete'), style: 'destructive', onPress: async () => {
      try {
        await api.deleteFilm(film.id);
        void queryClient.invalidateQueries({ queryKey: qk.films });
        router.back();
      } catch (e) { toast(errorMessage(e), 'error'); }
    } },
  ]);

  return (
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32, gap: 18 }} keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} />}>
      <Stack.Screen options={{ title: film.title || t('film.untitled'),
        headerRight: () => <IconButton icon="trash" label={t('common.delete')} size={20} onPress={remove} /> }} />

      <View style={{ gap: 6 }}>
        <Text variant="caption" tone={film.status === 'failed' ? 'danger' : film.status === 'completed' ? 'success' : 'secondary'}>
          {t(`film.status.${film.status}`)}{film.total_s ? ` · ${formatDuration(film.total_s)}` : ''}
        </Text>
        <Text variant="body" tone="secondary">{t(`film.hint.${film.status}`)}</Text>
        {active ? <ProgressBar value={film.progress.total ? film.progress.done / film.progress.total : null} /> : null}
      </View>

      {film.status === 'failed' ? (
        <Banner tone="danger" title={t('film.failed')} body={film.error ?? undefined}
          action={<Row gap={8}>
            <Button compact title={t('common.retry')} icon="retry" loading={busy} onPress={() => void act(() => api.retryFilm(film.id))} />
            {film.scenes.length === 0 ? (
              <Button compact variant="secondary" title={t('film.rewrite')} onPress={() => void act(() => api.rewriteStoryboard(film.id))} />
            ) : null}
          </Row>} />
      ) : null}

      {film.final_media_id ? (
        <View style={{ gap: 8 }}>
          <Still mediaId={film.final_media_id} state="done" ratio={16 / 9} play />
          <Button title={t('film.watch')} icon="play" onPress={() => openMedia(film.final_media_id!)} />
        </View>
      ) : null}

      <CastStrip cast={film.cast} />

      {film.status === 'review' ? (
        <Section title={t('film.storyboard')}>
          {film.style ? <Text variant="caption" tone="secondary">{t('film.style')}: {film.style}</Text> : null}
          {scenes.map((s, i) => (
            <SceneEditor key={s.id ?? i} scene={s} index={i} start={scenes.slice(0, i).reduce((n, x) => n + x.seconds, 0)}
              onChange={(p) => edit(i, p)} onRemove={scenes.length > 1 ? () => setDraft(scenes.filter((_, j) => j !== i)) : undefined} />
          ))}
          <Text variant="caption" tone="tertiary">{t('film.total', { time: formatDuration(total) })}</Text>
          <Button title={t('film.makeFrames')} icon="image" loading={busy} disabled={incomplete} onPress={() => void approveBoard()} />
          <Button variant="secondary" title={t('film.rewrite')} icon="retry" disabled={busy}
            onPress={() => void act(() => api.rewriteStoryboard(film.id))} />
        </Section>
      ) : film.scenes.length ? (
        <Section title={t('film.scenes')}>
          {film.scenes.map((s, i) => <SceneCard key={s.id} film={film} scene={s} index={i} onRedo={(part) => redo(s, part)} />)}
        </Section>
      ) : active ? (
        <View style={{ alignItems: 'center', gap: 10, paddingVertical: 24 }}>
          <ActivityIndicator color={c.textSecondary} />
          <Text variant="caption" tone="secondary">{t('film.writing')}</Text>
        </View>
      ) : null}

      {film.status === 'frames' ? (
        <Button title={t('film.makeVideos')} icon="video" loading={busy} onPress={() => void act(() => api.makeFilmVideos(film.id))} />
      ) : null}
      {active ? (
        <Button variant="ghost" title={t('film.cancel')} icon="stop" disabled={busy} onPress={() => void act(() => api.cancelFilm(film.id))} />
      ) : null}
    </ScrollView>
  );
}
