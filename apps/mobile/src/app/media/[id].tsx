import { useQuery } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, KeyboardAvoidingView, Linking, Platform, ScrollView, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { newIdempotencyKey } from '@las/api-client';
import {
  EMPTY_EXPANSION, expandAllowed, formatBytes, formatDuration, frameChoices, hasExpansion, isExpandModel, isExtractModel,
  isFixModel, isTryOnModel, nearestChoice, type ExpandSides,
} from '@las/core';
import type { Media } from '@las/types';

import { useMediaHeaders } from '@/components/AuthImage';
import { ExpandCanvas } from '@/components/ExpandCanvas';
import { Icon, type IconName } from '@/components/Icon';
import { Button, Chip, EmptyState, Field, IconButton, Row, Slider, Text, Touchable } from '@/components/ui';
import { VideoPlayer } from '@/components/VideoPlayer';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { confirmAction } from '@/lib/confirm';
import { haptics } from '@/lib/haptics';
import { restoreMedia, saveToPhotos, shareMedia } from '@/lib/media';
import { queryClient, qk } from '@/lib/queryClient';
import { useJobs } from '@/state/jobs';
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
  // Fix is its own pipeline: a model whose only task is image_fix (inspect the picture, then repair it).
  const fixModel = (models.data?.items ?? []).find((x) => x.installed && isFixModel(x));
  const canFix = m?.kind === 'image' && !!fixModel;
  // Change clothes: this picture becomes "the person" on the try-on screen.
  const canTryOn = m?.kind === 'image' && (models.data?.items ?? []).some((x) => x.installed && isTryOnModel(x));
  // Fixes and extensions repeat an edit of another item, so "Regenerate" (a fresh generation) doesn't apply.
  const isDerived = ['image_fix', 'video_extend', 'try_on', 'extract_clothes', 'image_expand']
    .includes(String((m?.meta as Record<string, unknown> | null)?.task ?? ''));
  // Get the clothes: the outfit in this picture, alone on white (ready to use on Change clothes).
  const extractModel = (models.data?.items ?? []).find((x) => x.installed && isExtractModel(x));
  const canExtract = m?.kind === 'image' && !!extractModel;
  const [extracting, setExtracting] = useState(false);
  const extractKey = useRef(newIdempotencyKey());
  const startExtract = async () => {
    if (!m || !extractModel) return;
    setExtracting(true);
    try {
      const res = await api.createJob({
        task: 'extract_clothes', model_id: extractModel.id, params: {}, input_media_ids: [m.id],
      }, extractKey.current);
      extractKey.current = newIdempotencyKey();
      useJobs.getState().upsert([res.job]);
      haptics.success();
      router.push({ pathname: '/job/[id]', params: { id: res.job.id } });
    } catch (e) {
      haptics.error();
      toast(errorMessage(e), 'error'); // a network error keeps the key, so a retry never queues it twice
    } finally {
      setExtracting(false);
    }
  };
  // Expand: new scenery added on the chosen sides; the original part is pasted back unchanged.
  const expandModel = (models.data?.items ?? []).find((x) => x.installed && isExpandModel(x));
  const canExpand = m?.kind === 'image' && !!expandModel && !!m.width && !!m.height;
  const [expandOpen, setExpandOpen] = useState(false);
  const [expandSides, setExpandSides] = useState<ExpandSides>(EMPTY_EXPANSION);
  const [expandNote, setExpandNote] = useState('');
  const [expanding, setExpanding] = useState(false);
  const expandRequest = useRef<{ fingerprint: string; key: string } | null>(null);
  const resetExpand = () => {
    setExpandOpen(false);
    setExpandSides(EMPTY_EXPANSION);
    setExpandNote('');
  };
  const startExpand = async () => {
    if (!m || !expandModel || expanding || !expandAllowed(m.width, m.height, expandSides)) return;
    const note = expandNote.trim();
    const params = { ...expandSides, ...(note ? { prompt: note } : {}) };
    const fingerprint = JSON.stringify([m.id, expandModel.id, params]);
    if (expandRequest.current?.fingerprint !== fingerprint) expandRequest.current = { fingerprint, key: newIdempotencyKey() };
    setExpanding(true);
    try {
      const res = await api.createJob({
        task: 'image_expand', model_id: expandModel.id, params, input_media_ids: [m.id],
      }, expandRequest.current.key);
      expandRequest.current = null;
      useJobs.getState().upsert([res.job]);
      haptics.success();
      resetExpand();
      router.push({ pathname: '/job/[id]', params: { id: res.job.id } });
    } catch (e) {
      haptics.error();
      toast(errorMessage(e), 'error'); // a network error keeps the key, so a retry never queues it twice
    } finally {
      setExpanding(false);
    }
  };
  const [fixOpen, setFixOpen] = useState(false);
  const [fixNote, setFixNote] = useState('');
  const [fixing, setFixing] = useState(false);
  const fixKey = useRef(newIdempotencyKey());

  const startFix = async () => {
    if (!m || !fixModel) return;
    setFixing(true);
    try {
      const note = fixNote.trim();
      const res = await api.createJob({
        task: 'image_fix', model_id: fixModel.id, params: note ? { prompt: note } : {}, input_media_ids: [m.id],
      }, fixKey.current);
      fixKey.current = newIdempotencyKey();
      useJobs.getState().upsert([res.job]);
      haptics.success();
      setFixOpen(false);
      setFixNote('');
      router.push({ pathname: '/job/[id]', params: { id: res.job.id } });
    } catch (e) {
      haptics.error();
      toast(errorMessage(e), 'error'); // a network error keeps the key, so a retry never queues a second fix
    } finally {
      setFixing(false);
    }
  };

  // Extend: continue this video from its last 0.7 s with a new clip; the longer copy is saved as a new video.
  const extendModels = (models.data?.items ?? []).filter((x) => x.installed && x.tasks.includes('video_extend'));
  const canExtend = m?.kind === 'video' && extendModels.length > 0;
  const [extendOpen, setExtendOpen] = useState(false);
  const [extendModelId, setExtendModelId] = useState<string | null>(null);
  const [extendPrompt, setExtendPrompt] = useState('');
  const [extendStop, setExtendStop] = useState<number | null>(null);
  const [extending, setExtending] = useState(false);
  const extendKey = useRef(newIdempotencyKey());
  const extendModel = extendModels.find((x) => x.id === extendModelId) ?? extendModels.find((x) => x.id === m?.model_id)
    ?? extendModels.find((x) => x.registry_defaults.includes('video_extend')) ?? extendModels[0];
  const extendCaps = extendModel?.capabilities?.tasks.video_extend;
  const extendStops = extendCaps?.params.frames ? frameChoices(extendCaps.params.frames) : [];
  const overlap = extendCaps?.overlap_frames ?? 0;
  const extendFps = Number(extendCaps?.params.fps?.default ?? 24);
  const stopIndex = Math.min(extendStop ?? nearestChoice(extendStops, 121), Math.max(0, extendStops.length - 1));
  const addedSeconds = (i: number) => ((extendStops[i] ?? overlap) - overlap) / extendFps;

  const startExtend = async () => {
    if (!m || !extendModel || !extendStops.length) return;
    setExtending(true);
    try {
      const prompt = extendPrompt.trim();
      const res = await api.createJob({
        task: 'video_extend', model_id: extendModel.id, input_media_ids: [m.id],
        params: { frames: extendStops[stopIndex], ...(prompt ? { prompt } : {}) },
      }, extendKey.current);
      extendKey.current = newIdempotencyKey();
      useJobs.getState().upsert([res.job]);
      haptics.success();
      setExtendOpen(false);
      setExtendPrompt('');
      router.push({ pathname: '/job/[id]', params: { id: res.job.id } });
    } catch (e) {
      haptics.error();
      toast(errorMessage(e), 'error'); // a network error keeps the key, so a retry never queues it twice
    } finally {
      setExtending(false);
    }
  };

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
    confirmAction(t('media.deleteConfirm'), t('gallery.deleteHint'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('common.delete'), style: 'destructive', onPress: async () => {
        try {
          await api.deleteMedia(m.id);
          void queryClient.invalidateQueries({ queryKey: ['media'] });
          haptics.success();
          toast(t('media.deleted'), 'success', { label: t('common.undo'), onPress: () => void restoreMedia([m.id], t) });
          close();
        } catch (e) { toast(errorMessage(e), 'error'); }
      } },
    ]);
  };
  const goCreate = (p: Record<string, string>) => router.dismissTo({ pathname: '/create', params: p });

  if (expandOpen && canExpand && m.width && m.height) {
    const valid = expandAllowed(m.width, m.height, expandSides);
    return <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1, backgroundColor: c.surface, paddingTop: insets.top + 4, paddingBottom: insets.bottom + 10, paddingHorizontal: 12, gap: 10 }}>
      <Row style={{ justifyContent: 'space-between' }}>
        <Text variant="heading">{t('media.expandTitle')}</Text>
        <Button compact title={t('common.close')} variant="secondary" disabled={expanding} onPress={resetExpand} />
      </Row>
      <Text variant="caption" tone="secondary">{t('media.expandBody')}</Text>
      <ExpandCanvas image={headers ? { uri: fileUri, headers, cacheKey: `${m.id}-file` } : null}
        width={m.width} height={m.height} sides={expandSides} onChange={setExpandSides} disabled={expanding} />
      {!valid && hasExpansion(expandSides) ? <Text variant="caption" tone="warning" accessibilityLiveRegion="polite">
        {t('media.expandTooLong')}
      </Text> : null}
      <Field value={expandNote} onChangeText={setExpandNote} placeholder={t('media.expandNote')} maxLength={500}
        editable={!expanding} returnKeyType="done" accessibilityLabel={t('media.expandNoteLabel')} />
      <Row>
        <Button title={t('media.expandReset')} variant="secondary" disabled={expanding || !hasExpansion(expandSides)}
          onPress={() => setExpandSides(EMPTY_EXPANSION)} />
        <Button title={t('media.expandStart')} icon="expandImage" loading={expanding}
          disabled={!valid} onPress={() => void startExpand()} style={{ flex: 1 }} />
      </Row>
    </KeyboardAvoidingView>;
  }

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
          {m.kind === 'image' && !canExpand ? <Text variant="caption" tone="tertiary">{t('media.editUnavailable')}</Text> : null}
        </ScrollView>
      ) : null}

      {fixOpen ? (
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={insets.bottom + 96}
          style={{ position: 'absolute', left: 12, right: 12, bottom: insets.bottom + 96, zIndex: 4 }}>
          <View style={{ backgroundColor: c.surfaceRaised, borderRadius: radii.lg, padding: 16, gap: 12 }}>
            <Row style={{ justifyContent: 'space-between' }}>
              <Text variant="heading">{t('media.fixTitle')}</Text>
              <IconButton icon="close" label={t('common.close')} size={18} onPress={() => setFixOpen(false)} />
            </Row>
            <Text variant="caption" tone="secondary">{t('media.fixBody')}</Text>
            <Field value={fixNote} onChangeText={setFixNote} placeholder={t('media.fixNote')} maxLength={500}
              returnKeyType="go" onSubmitEditing={() => void startFix()} accessibilityLabel={t('media.fixNoteLabel')} />
            <Button title={t('media.fixStart')} icon="fix" loading={fixing} onPress={() => void startFix()} />
          </View>
        </KeyboardAvoidingView>
      ) : null}

      {extendOpen && extendModel ? (
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={insets.bottom + 96}
          style={{ position: 'absolute', left: 12, right: 12, bottom: insets.bottom + 96, zIndex: 4 }}>
          <View style={{ backgroundColor: c.surfaceRaised, borderRadius: radii.lg, padding: 16, gap: 12 }}>
            <Row style={{ justifyContent: 'space-between' }}>
              <Text variant="heading">{t('media.extendTitle')}</Text>
              <IconButton icon="close" label={t('common.close')} size={18} onPress={() => setExtendOpen(false)} />
            </Row>
            <Text variant="caption" tone="secondary">{overlap === 1 ? t('media.extendFromFrame') : t('media.extendBody')}</Text>
            {extendModels.length > 1 ? (
              <Row gap={8} style={{ flexWrap: 'wrap' }}>
                {extendModels.map((x) => (
                  <Chip key={x.id} label={x.name} selected={x.id === extendModel.id} onPress={() => setExtendModelId(x.id)} />
                ))}
              </Row>
            ) : null}
            <Field value={extendPrompt} onChangeText={setExtendPrompt} placeholder={t('media.extendPrompt')} maxLength={4000}
              multiline accessibilityLabel={t('media.extendPromptLabel')} />
            {extendStops.length > 1 ? (
              <Slider label={t('media.extendAdds')} count={extendStops.length} index={stopIndex} onChange={setExtendStop}
                format={(i) => `+${addedSeconds(i).toFixed(1)} s`}
                startLabel={`+${addedSeconds(0).toFixed(1)} s`}
                endLabel={t('media.extendTotal', { seconds: ((m.duration_s ?? 0) + addedSeconds(stopIndex)).toFixed(1) })} />
            ) : null}
            <Button title={t('media.extendStart')} icon="extend" loading={extending} onPress={() => void startExtend()} />
          </View>
        </KeyboardAvoidingView>
      ) : null}

      {/* Up to eight actions: scroll sideways on a narrow phone instead of squeezing the labels. */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, backgroundColor: 'rgba(0,0,0,0.6)' }}
        contentContainerStyle={{ paddingBottom: insets.bottom + 8, paddingTop: 8, paddingHorizontal: 4, flexGrow: 1,
          justifyContent: 'space-around' }}>
        <Action icon="save" label={t('media.save')} busy={busy === 'save'} onPress={() => void save()} />
        <Action icon="share" label={t('media.share')} busy={busy === 'share'} onPress={() => void share()} />
        {canAnimate ? <Action icon="animate" label={t('media.animate')} onPress={() => goCreate({ mode: 'video', input: m.id })} /> : null}
        {canReimagine ? <Action icon="reimagine" label={t('media.reimagine')} onPress={() => goCreate({ mode: 'image', input: m.id })} /> : null}
        {canFix ? <Action icon="fix" label={t('media.fix')} onPress={() => { setInfo(false); setExpandOpen(false); setFixOpen(!fixOpen); }} /> : null}
        {canExpand ? <Action icon="expandImage" label={t('media.expand')}
          onPress={() => { setInfo(false); setFixOpen(false); setExpandOpen(true); }} /> : null}
        {canTryOn ? <Action icon="clothes" label={t('media.tryOn')}
          onPress={() => router.push({ pathname: '/tryon', params: { person: m.id } })} /> : null}
        {canExtract ? <Action icon="hanger" label={t('media.getClothes')} busy={extracting}
          onPress={() => void startExtract()} /> : null}
        {canExtend ? <Action icon="extend" label={t('media.extend')}
          onPress={() => { setInfo(false); setExtendOpen(!extendOpen); }} /> : null}
        {m.job_id && !isDerived ? <Action icon="retry" label={t('media.regenerate')} onPress={() => goCreate({ from: m.job_id! })} /> : null}
        <Action icon="trash" label={t('media.delete')} tone="danger" onPress={remove} />
      </ScrollView>
    </View>
  );
}
