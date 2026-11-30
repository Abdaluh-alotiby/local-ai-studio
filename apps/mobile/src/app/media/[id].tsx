import { useQuery } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Alert, Linking, ScrollView, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatBytes, formatDuration } from '@las/core';
import type { Media } from '@las/types';

import { useMediaHeaders } from '@/components/AuthImage';
import { Icon, type IconName } from '@/components/Icon';
import { EmptyState, IconButton, Row, Text, Touchable } from '@/components/ui';
import { VideoPlayer } from '@/components/VideoPlayer';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { saveToPhotos, shareMedia } from '@/lib/media';
import { queryClient, qk } from '@/lib/queryClient';
import { toast } from '@/state/toast';
import { useTheme } from '@/theme';

function Action({ icon, label, onPress, busy, tone = 'primary' }: {
  icon: IconName; label: string; onPress: () => void; busy?: boolean; tone?: 'primary' | 'danger';
}) {
  const { c } = useTheme();
  const color = tone === 'danger' ? c.danger : '#fff';
  return (
    <Touchable accessibilityRole="button" accessibilityLabel={label} disabled={busy} onPress={() => { haptics.tap(); onPress(); }}
      style={{ alignItems: 'center', gap: 4, minWidth: 60, paddingVertical: 6 }}>
      {busy ? <ActivityIndicator color={color} /> : <Icon name={icon} size={22} color={color} />}
      <Text variant="caption" style={{ color, fontSize: 11 }} numberOfLines={1}>{label}</Text>
    </Touchable>
  );
}

export default function MediaViewer() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, i18n } = useTranslation();
  const { c, radii } = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const headers = useMediaHeaders();
  const [info, setInfo] = useState(false);
  const [busy, setBusy] = useState<'save' | 'share' | null>(null);
  const q = useQuery({ queryKey: qk.mediaItem(id), queryFn: () => api.mediaItem(id) });
  const models = useQuery({ queryKey: qk.models, queryFn: () => api.models() });
  const m = q.data;

  const installedTasks = new Set((models.data?.items ?? []).filter((x) => x.installed).flatMap((x) => x.tasks));
  const canAnimate = m?.kind === 'image' && installedTasks.has('image_to_video');
  const canReimagine = m?.kind === 'image' && installedTasks.has('image_to_image');

  const update = (next: Media) => {
    queryClient.setQueryData(qk.mediaItem(id), next);
    void queryClient.invalidateQueries({ queryKey: ['media'] });
  };

  const close = () => (router.canGoBack() ? router.back() : router.replace('/gallery'));

  if (!m) {
    return (
      <View style={{ flex: 1, backgroundColor: '#000', paddingTop: insets.top }}>
        <IconButton icon="close" label={t('common.close')} onPress={close} />
        {q.isError ? <EmptyState icon="warning" title={t('media.notFound')} body={errorMessage(q.error)} />
          : <ActivityIndicator style={{ marginTop: 80 }} color="#fff" />}
      </View>
    );
  }

  const params = ((m.meta as Record<string, unknown> | null)?.params ?? {}) as Record<string, unknown>;
  const fileUri = api.mediaUrl(m.urls.file);
  const stageH = height - insets.top - insets.bottom - 140;

  const toggleFavorite = async () => {
    try { update(await api.patchMedia(m.id, { favorite: !m.favorite })); } catch (e) { toast(errorMessage(e), 'error'); }
  };
  const save = async () => {
    setBusy('save');
    try {
      const r = await saveToPhotos(m);
      if (r === 'saved') { haptics.success(); toast(t('media.saved'), 'success'); }
      else toast(t('media.photosDenied'), 'error', { label: t('common.openSettings'), onPress: () => void Linking.openSettings() });
    } catch (e) { toast(errorMessage(e), 'error'); } finally { setBusy(null); }
  };
  const share = async () => {
    setBusy('share');
    try { await shareMedia(m); } catch (e) { toast(errorMessage(e), 'error'); } finally { setBusy(null); }
  };
  const remove = () => {
    Alert.alert(t('media.deleteConfirm'), t('gallery.deleteHint'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('common.delete'), style: 'destructive', onPress: async () => {
        try {
          await api.deleteMedia(m.id);
          void queryClient.invalidateQueries({ queryKey: ['media'] });
          haptics.success();
          close();
        } catch (e) { toast(errorMessage(e), 'error'); }
      } },
    ]);
  };
  const goCreate = (p: Record<string, string>) => router.dismissTo({ pathname: '/create', params: p });

  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <View style={{ paddingTop: insets.top, paddingHorizontal: 4, flexDirection: 'row', justifyContent: 'space-between', zIndex: 2 }}>
        <IconButton icon="close" label={t('common.close')} onPress={close} style={{ backgroundColor: 'transparent' }} />
        <Row gap={0}>
          <IconButton icon={m.favorite ? 'heartFill' : 'heart'} label={m.favorite ? t('media.unfavorite') : t('media.favorite')}
            onPress={() => void toggleFavorite()} tone={m.favorite ? 'accent' : 'primary'} />
          <IconButton icon="info" label={t('media.info')} onPress={() => setInfo(!info)} tone={info ? 'accent' : 'primary'} />
        </Row>
      </View>

      <View style={{ flex: 1, justifyContent: 'center' }}>
        {!headers ? <ActivityIndicator color="#fff" />
          : m.kind === 'video' ? <VideoPlayer uri={api.mediaUrl(m.urls.stream)} headers={headers} />
          : (
            <ScrollView maximumZoomScale={4} minimumZoomScale={1} centerContent bouncesZoom
              showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false} contentContainerStyle={{ alignItems: 'center', justifyContent: 'center' }}>
              <Image source={{ uri: fileUri, headers, cacheKey: `${m.id}-file` }} placeholder={{ uri: api.mediaUrl(m.urls.thumbnail), headers }}
                style={{ width, height: stageH }} contentFit="contain" accessibilityLabel={m.prompt ?? t('create.image')} transition={150} />
            </ScrollView>
          )}
      </View>

      {info ? (
        <ScrollView style={{ position: 'absolute', left: 12, right: 12, bottom: insets.bottom + 96, maxHeight: height * 0.45,
          backgroundColor: c.surfaceRaised, borderRadius: radii.lg, zIndex: 3 }} contentContainerStyle={{ padding: 16, gap: 10 }}>
          {m.prompt ? (
            <View style={{ gap: 4 }}>
              <Row style={{ justifyContent: 'space-between' }}>
                <Text variant="overline" tone="tertiary">{t('media.prompt')}</Text>
                <IconButton icon="copy" label={t('media.copyPrompt')} size={16}
                  onPress={() => { void Clipboard.setStringAsync(m.prompt ?? ''); toast(t('common.copied'), 'success'); }} />
              </Row>
              <Text variant="body" selectable>{m.prompt}</Text>
            </View>
          ) : null}
          {[
            [t('media.model'), m.model_id],
            [t('media.size'), m.width && m.height ? `${m.width} × ${m.height}` : null],
            [t('media.duration'), m.duration_s ? `${formatDuration(m.duration_s)} · ${m.frames ?? '?'}f · ${m.fps ?? '?'} fps` : null],
            [t('media.seed'), params.seed !== undefined ? String(params.seed) : null],
            [t('create.steps'), params.steps !== undefined ? String(params.steps) : null],
            [t('media.file'), `${m.mime} · ${formatBytes(m.bytes, i18n.language)}`],
            [t('media.created'), new Date(m.created_at).toLocaleString(i18n.language)],
          ].filter(([, v]) => v).map(([k, v]) => (
            <Row key={k} style={{ justifyContent: 'space-between' }}>
              <Text variant="caption" tone="secondary">{k}</Text>
              <Text variant="mono" style={{ flexShrink: 1, textAlign: 'right' }} selectable>{v}</Text>
            </Row>
          ))}
          {m.kind === 'image' ? <Text variant="caption" tone="tertiary">{t('media.editUnavailable')}</Text> : null}
        </ScrollView>
      ) : null}

      <View style={{ paddingBottom: insets.bottom + 8, paddingTop: 8, flexDirection: 'row', justifyContent: 'space-around',
        backgroundColor: 'rgba(0,0,0,0.6)' }}>
        <Action icon="save" label={t('media.save')} busy={busy === 'save'} onPress={() => void save()} />
        <Action icon="share" label={t('media.share')} busy={busy === 'share'} onPress={() => void share()} />
        {canAnimate ? <Action icon="animate" label={t('media.animate')} onPress={() => goCreate({ mode: 'video', input: m.id })} /> : null}
        {canReimagine ? <Action icon="reimagine" label={t('media.reimagine')} onPress={() => goCreate({ mode: 'image', input: m.id })} /> : null}
        {m.job_id ? <Action icon="retry" label={t('media.regenerate')} onPress={() => goCreate({ from: m.job_id! })} /> : null}
        <Action icon="trash" label={t('media.delete')} tone="danger" onPress={remove} />
      </View>
    </View>
  );
}
