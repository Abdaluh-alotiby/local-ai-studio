import { useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError, newIdempotencyKey } from '@las/api-client';
import {
  ASPECT_RATIOS, CAMERA_MOVES, RESOLUTION_PRESETS, applyCameraMove, cleanParams,
  frameChoices, framesForDuration, isGenerationModel, isTryOnModel, nearestChoice, resolveDefaults, secondsForFrames, sizeForAspect, sizeForResolution, specsFor, validateParams,
  waitForJob,
  type AspectRatio, type CameraMoveId, type ParamErrors, type Params,
} from '@las/core';
import type { Capabilities, Media, Model, ParamSpec, Task } from '@las/types';

import { AuthImage } from '@/components/AuthImage';
import { Screen } from '@/components/Screen';
import {
  Banner, Button, Card, Chip, EmptyState, Field, IconButton, Row, Section, Segmented, Slider, Stepper, Text,
} from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { pickImage, pickVideo, uploadPicked, uploadPickedVideo, type PickedImage } from '@/lib/media';
import { ensureNotificationPermission } from '@/lib/notify';
import { qk } from '@/lib/queryClient';
import { useJobs } from '@/state/jobs';
import { usePrefs } from '@/state/prefs';
import { toast } from '@/state/toast';
import { useTheme } from '@/theme';

type Mode = 'image' | 'video';

type CreateTask = 'text_to_image' | 'image_to_image' | 'image_to_video' | 'text_to_video' | 'video_to_video';

function chooseTask(caps: Capabilities, mode: Mode, hasInput: boolean): CreateTask | null {
  const has = (t: Task) => !!caps.tasks[t];
  if (mode === 'image') return hasInput ? (has('image_to_image') ? 'image_to_image' : null) : has('text_to_image') ? 'text_to_image' : null;
  return hasInput ? (has('image_to_video') ? 'image_to_video' : null) : has('text_to_video') ? 'text_to_video' : null;
}

const randomSeed = () => Math.floor(Math.random() * 2 ** 32);

export default function Create() {
  const { t } = useTranslation();
  const { c, radii } = useTheme();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ mode?: string; input?: string; from?: string; edit?: string }>();
  const lastModel = usePrefs((s) => s.lastModel);
  const notifyPref = usePrefs((s) => s.notifyOnComplete);

  const [mode, setMode] = useState<Mode>(params.mode === 'video' ? 'video' : 'image');
  const [videoEdit, setVideoEdit] = useState(params.edit === 'video');
  const [modelId, setModelId] = useState<string | null>(null);
  const [input, setInput] = useState<Media | null>(null);
  const [localInput, setLocalInput] = useState<PickedImage | null>(null);
  const [uploading, setUploading] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [negative, setNegative] = useState('');
  const [preset, setPreset] = useState<string | null>(null);
  const [aspect, setAspect] = useState<string>('auto');
  const [resolution, setResolution] = useState<string | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [move, setMove] = useState<CameraMoveId | null>(null);
  const [count, setCount] = useState(1);
  const [seedMode, setSeedMode] = useState<'random' | 'fixed'>('random');
  const [seed, setSeed] = useState(String(randomSeed()));
  const [overrides, setOverrides] = useState<Params>({});
  const [advanced, setAdvanced] = useState(false);
  const [serverErrors, setServerErrors] = useState<ParamErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [attempted, setAttempted] = useState(false); // 'required' stays quiet until the first Generate tap
  const idemKey = useRef(newIdempotencyKey());

  // Route params: ?mode= switches tab, ?input= preloads a gallery image, ?from= copies a past job.
  const [seenMode, setSeenMode] = useState(params.mode);
  if (params.mode !== seenMode) { // adjust state while rendering when the route param changes
    setSeenMode(params.mode);
    if (params.mode === 'image' || params.mode === 'video') setMode(params.mode);
  }
  useEffect(() => {
    if (!params.input) return;
    void api.mediaItem(params.input).then((m) => { setInput(m); setVideoEdit(m.kind === 'video'); setLocalInput(null); setAspect('auto'); })
      .catch((e: unknown) => toast(errorMessage(e), 'error'));
  }, [params.input]);
  useEffect(() => {
    if (!params.from) return;
    void api.job(params.from).then(async (j) => {
      const p = j.params as Params;
      setMode(j.task === 'image_to_video' || j.task === 'text_to_video' || j.task === 'video_to_video' ? 'video' : 'image');
      setVideoEdit(j.task === 'video_to_video');
      setModelId(j.model_id);
      setPrompt(String(p.prompt ?? ''));
      setNegative(String(p.negative_prompt ?? ''));
      setPreset(j.preset ?? null);
      setSeedMode('random');
      const inputId = j.input_media_ids[0];
      setInput(inputId ? await api.mediaItem(inputId).catch(() => null) : null);
    }).catch((e: unknown) => toast(errorMessage(e), 'error'));
  }, [params.from]);

  const models = useQuery({ queryKey: qk.models, queryFn: () => api.models() });

  // The prompt writer: the text in the box is the idea; the full prompt replaces it (Undo puts it back).
  const writer = (models.data?.items ?? []).find((x) => x.tasks.includes('prompt_expand'));
  const [writing, setWriting] = useState(false);
  const writePrompt = async () => {
    const idea = prompt.trim();
    if (!idea || writing) return;
    setWriting(true);
    haptics.tap();
    try {
      const { job } = await api.expandPrompt({ idea, target: mode, ...(mode === 'video' && input?.kind === 'image' ? { input_media_id: input.id } : {}) });
      const done = await waitForJob((id) => api.job(id), job.id);
      const before = prompt;
      setPrompt(done.output_text ?? before);
      haptics.success();
      toast(t('create.written'), 'success', { label: t('common.undo'), onPress: () => setPrompt(before) });
    } catch (e) { toast(errorMessage(e), 'error'); } finally { setWriting(false); }
  };
  const installed = useMemo(
    () => (models.data?.items ?? []).filter((m) => m.kind === mode && m.installed && m.capabilities &&
      (videoEdit ? m.tasks.includes('video_to_video') : isGenerationModel(m))),
    [models.data, mode, videoEdit],
  );
  const canTryOn = (models.data?.items ?? []).some((m) => m.installed && isTryOnModel(m));
  const canFilm = (models.data?.items ?? []).some((m) => m.installed && m.id === 'film-director');
  const model: Model | undefined = installed.find((m) => m.id === modelId)
    ?? installed.find((m) => m.id === lastModel[mode]) ?? installed.find((m) => m.is_default) ?? installed[0];
  const caps = model?.capabilities ?? null;
  const hasInput = !!input || !!localInput;
  const task = caps ? videoEdit ? input?.kind === 'video' && caps.tasks.video_to_video ? 'video_to_video' : null
    : chooseTask(caps, mode, hasInput) : null;
  const specs: Record<string, ParamSpec> = caps && task ? specsFor(caps, task) : {};
  const presetIds = Object.keys(caps?.presets ?? {});
  const activePreset = preset && presetIds.includes(preset) ? preset : presetIds.includes('balanced') ? 'balanced' : (presetIds[0] ?? null);
  const base: Params = caps && task ? resolveDefaults(caps, task, activePreset) : {};

  // ---- size / length -------------------------------------------------------------------------
  const inW = input?.width ?? localInput?.width ?? null;
  const inH = input?.height ?? localInput?.height ?? null;
  const inputRatio: AspectRatio | null = inW && inH ? { id: 'input', w: inW, h: inH } : null;
  const defaultAspect = hasInput ? 'match' : mode === 'video' ? '16:9' : '1:1';
  const aspectId = aspect === 'auto' ? defaultAspect : aspect;
  const ratio = aspectId === 'match' ? inputRatio : ASPECT_RATIOS.find((a) => a.id === aspectId) ?? null;
  const wSpec = specs.width;
  const hSpec = specs.height;
  const area = Number(base.width ?? 1024) * Number(base.height ?? 1024);
  let size: { width: number; height: number } | null = null;
  if (wSpec && hSpec && ratio) {
    if (mode === 'video' && resolution) {
      const r = RESOLUTION_PRESETS.find((p) => p.id === resolution);
      size = r ? sizeForResolution(r, ratio, wSpec, hSpec).size : null;
    } else if (aspectId !== 'match') {
      size = sizeForAspect(ratio, area, wSpec, hSpec);
    }
  }
  // With "match image" and no explicit resolution the server fits the preset's pixel budget to the input's aspect.
  const fps = Number(base.fps ?? specs.fps?.default ?? 24);
  const frames = mode === 'video' && duration && specs.frames ? framesForDuration(duration, fps, specs.frames).preset : null;
  const stops = specs.frames ? frameChoices(specs.frames) : [];

  const finalPrompt = mode === 'video' && move ? applyCameraMove(prompt, move) : prompt;
  const raw: Params = {
    ...overrides,
    prompt: finalPrompt,
    ...(negative.trim() && caps?.supports_negative_prompt ? { negative_prompt: negative } : {}),
    ...(videoEdit ? {} : size ?? {}),
    ...(frames ? { frames } : {}),
    ...(specs.batch_size && count > 1 ? { batch_size: count } : {}),
    ...(seedMode === 'fixed' ? { seed: seed === '' ? '' : Number(seed) } : {}),
  };
  const effective: Params = { ...base, ...raw };
  const errors: ParamErrors = { ...(caps && task ? validateParams(caps, task, effective) : {}), ...serverErrors };
  const errText = (k: string) => (errors[k] && (attempted || errors[k] !== 'required') ? t(`create.errors.${errors[k]}` as 'create.errors.required', { defaultValue: errors[k] }) : null);

  const resetServerErrors = () => { if (Object.keys(serverErrors).length) setServerErrors({}); };

  async function choose(source: 'library' | 'camera') {
    const picked = await pickImage(source);
    if (!picked) return;
    setLocalInput(picked);
    setInput(null);
    setAspect('auto');
    setUploading(true);
    try {
      setInput(await uploadPicked(picked));
    } catch (e) {
      setLocalInput(null);
      // The toast is deliberately plain; keep the real cause (and what was picked) in the dev log.
      console.warn('upload failed', { type: picked.type, name: picked.name, size: `${picked.width}x${picked.height}`,
        error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) });
      toast(errorMessage(e), 'error');
    } finally {
      setUploading(false);
    }
  }

  async function chooseVideo() {
    const picked = await pickVideo();
    if (!picked) return;
    setLocalInput(picked);
    setInput(null);
    setUploading(true);
    try { setInput(await uploadPickedVideo(picked)); }
    catch (e) { setLocalInput(null); toast(errorMessage(e), 'error'); }
    finally { setUploading(false); }
  }

  async function submit() {
    if (!caps || !task || !model) return;
    setAttempted(true);
    if (Object.keys(errors).length) { haptics.warning(); toast(t('create.fixErrors'), 'error'); return; }
    setSubmitting(true);
    try {
      const res = await api.createJob({
        task, model_id: model.id, preset: activePreset, params: cleanParams(caps, task, raw),
        input_media_ids: input ? [input.id] : [],
      }, idemKey.current);
      idemKey.current = newIdempotencyKey();
      setAttempted(false);
      useJobs.getState().upsert([res.job]);
      usePrefs.getState().set({ lastModel: { ...lastModel, [mode]: model.id } });
      haptics.success();
      if (notifyPref) void ensureNotificationPermission();
      if (seedMode === 'random') setSeed(String(randomSeed()));
      router.push({ pathname: '/job/[id]', params: { id: res.job.id } });
    } catch (e) {
      haptics.error();
      if (e instanceof ApiError && e.code === 'invalid_parameters') setServerErrors(e.fieldErrors);
      // Network errors keep the same idempotency key, so retrying never creates a duplicate job.
      toast(errorMessage(e), 'error');
    } finally {
      setSubmitting(false);
    }
  }

  // ---- render --------------------------------------------------------------------------------
  const modeSwitch = (
    <Segmented<Mode> value={mode} onChange={(m) => { setMode(m); setVideoEdit(false); if (videoEdit) { setInput(null); setLocalInput(null); } setModelId(null); setResolution(null); setDuration(null); setAspect('auto'); resetServerErrors(); }}
      options={[{ value: 'image', label: t('create.image'), icon: 'image' }, { value: 'video', label: t('create.video'), icon: 'video' }]} />
  );
  const editVideoSwitch = mode === 'video' ? (
    <Chip label={t('create.editVideo')} selected={videoEdit} onPress={() => {
      setVideoEdit(!videoEdit);
      setInput(null);
      setLocalInput(null);
      setModelId(null);
      setDuration(null);
      setResolution(null);
      setAspect('auto');
      resetServerErrors();
    }} />
  ) : null;

  if (models.isLoading) {
    return <Screen title={t('tabs.create')}>{modeSwitch}<ActivityIndicator color={c.textSecondary} /></Screen>;
  }
  if (!installed.length) {
    return (
      <Screen title={t('tabs.create')}>
        {modeSwitch}
        {editVideoSwitch}
        <EmptyState icon="models" title={t('create.noModels', { kind: t(mode === 'image' ? 'create.image' : 'create.video').toLowerCase() })}
          body={t('create.installHint')} action={<Button title={t('create.openModels')} onPress={() => router.push('/models')} />} />
      </Screen>
    );
  }

  const preview = input ? <AuthImage path={input.urls.thumbnail} style={{ width: 88, height: 88 }} contentFit="cover" />
    : localInput ? <Image source={{ uri: localInput.uri }} style={{ width: 88, height: 88 }} contentFit="cover" /> : null;
  const showAspect = !videoEdit && (mode === 'image' || !hasInput || resolution !== null);
  const stepsSpec = specs.steps;
  const cfgSpec = specs.cfg;
  const denoiseSpec = specs.denoise;
  const shownW = size?.width ?? (aspectId === 'match' ? null : Number(effective.width ?? 0));
  const shownH = size?.height ?? (aspectId === 'match' ? null : Number(effective.height ?? 0));
  const effFrames = Number(effective.frames ?? 0);

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Screen title={t('tabs.create')}>
        {modeSwitch}
        {editVideoSwitch}
        {mode === 'image' && canTryOn ? (
          <Button variant="secondary" icon="clothes" title={t('tryon.open')} onPress={() => router.push('/tryon')} />
        ) : null}
        {mode === 'video' && canFilm ? (
          <Button variant="secondary" icon="video" title={t('film.open')} onPress={() => router.push('/films')} />
        ) : null}

        {installed.length > 1 ? (
          <Section title={t('create.model')}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              {installed.map((m) => (
                <Chip key={m.id} label={m.name} selected={m.id === model?.id}
                  onPress={() => { setModelId(m.id); setPreset(null); setResolution(null); setDuration(null); resetServerErrors(); }} />
              ))}
            </ScrollView>
          </Section>
        ) : null}

        <Section title={t(videoEdit ? 'create.chooseVideo' : 'create.input')}>
          {hasInput ? (
            <Card style={{ padding: 10 }}>
              <Row gap={12}>
                <View style={{ width: 88, height: 88, borderRadius: radii.sm, overflow: 'hidden' }}>{preview}</View>
                <View style={{ flex: 1, gap: 4 }}>
                  {uploading ? <Row gap={6}><ActivityIndicator size="small" color={c.accent} /><Text variant="caption" tone="secondary">{t('create.uploading')}</Text></Row>
                    : <Text variant="caption" tone="secondary">{inW && inH ? `${inW} × ${inH}` : ''}</Text>}
                  <Text variant="caption" tone="secondary">{mode === 'image' ? t('create.imageToImage') : ''}</Text>
                </View>
                <IconButton icon="close" label={t('create.removeImage')} onPress={() => { setInput(null); setLocalInput(null); setAspect('auto'); setResolution(null); }} />
              </Row>
            </Card>
          ) : (
            <View style={{ gap: 8 }}>
              {videoEdit ? <Button variant="secondary" icon="video" title={t('create.chooseVideo')}
                onPress={() => void chooseVideo()} /> : <Row gap={8}>
                <Button style={{ flex: 1 }} variant="secondary" icon="photoAdd" title={t('create.library')} onPress={() => void choose('library')} />
                <Button style={{ flex: 1 }} variant="secondary" icon="camera" title={t('create.camera')} onPress={() => void choose('camera')} />
              </Row>}
              <Button variant="ghost" compact icon="gallery" title={t('create.fromGallery')}
                onPress={() => router.push({ pathname: '/gallery', params: { pick: videoEdit ? 'edit-video' : mode } })} />
              {videoEdit ? <Text variant="caption" tone="tertiary">{t('create.editVideoHint')}</Text>
                : mode === 'video' && caps && !caps.tasks.text_to_video ? <Text variant="caption" tone="warning">{t('create.needsImage')}</Text>
                : mode === 'video' ? <Text variant="caption" tone="tertiary">{t('create.textToVideo')}</Text> : null}
            </View>
          )}
        </Section>

        <Section title={t('create.prompt')}>
          <Field value={prompt} onChangeText={(v) => { setPrompt(v); resetServerErrors(); }} multiline maxLength={4000}
            placeholder={task === 'text_to_image' ? t('create.promptImage') : mode === 'video' ? t('create.promptVideo') : t('create.promptOptional')}
            style={{ minHeight: 96, textAlignVertical: 'top' }} error={errText('prompt')}
            hint={prompt.length > 3500 ? `${prompt.length} / 4000` : undefined} />
          <Button compact variant="ghost" icon="sparkles" loading={writing} disabled={!prompt.trim() || !writer?.installed}
            title={writing ? t('create.writing') : t('create.write')} onPress={() => void writePrompt()}
            accessibilityHint={writer?.installed ? t('create.writeHint') : t('create.writerMissing')} style={{ alignSelf: 'flex-start' }} />
          {writer && !writer.installed ? <Text variant="caption" tone="secondary">{t('create.writerMissing')}</Text> : null}
          {caps?.supports_negative_prompt ? (
            <Field value={negative} onChangeText={setNegative} placeholder={t('create.negativeHint')} label={t('create.negative')}
              error={errText('negative_prompt')} />
          ) : null}
        </Section>

        {presetIds.length ? (
          <Section title={t('create.quality')}>
            <Row gap={8} style={{ flexWrap: 'wrap' }}>
              {presetIds.map((p) => (
                <Chip key={p} label={t(`create.presets.${p}` as 'create.presets.draft', { defaultValue: p })} selected={p === activePreset}
                  onPress={() => { setPreset(p); setOverrides({}); resetServerErrors(); }} />
              ))}
            </Row>
          </Section>
        ) : null}

        {mode === 'video' && !videoEdit && stops.length > 1 ? (
          <Section title={t('create.duration')}>
            {/* Stops are exactly the lengths this model accepts, so the range follows the selected model. */}
            <Slider label={t('create.duration')} count={stops.length}
              index={nearestChoice(stops, frames ?? Number(base.frames ?? stops[0]))}
              onChange={(i) => setDuration(secondsForFrames(stops[i]!, fps))}
              format={(i) => `${secondsForFrames(stops[i]!, fps).toFixed(1)} s`}
              startLabel={`${secondsForFrames(stops[0]!, fps).toFixed(1)} s`}
              endLabel={t('create.maxLength', { seconds: secondsForFrames(stops.at(-1)!, fps).toFixed(1) })} />
          </Section>
        ) : null}

        {mode === 'video' && !videoEdit && wSpec && hSpec ? (
          <Section title={t('create.resolution')}>
            <Row gap={8} style={{ flexWrap: 'wrap' }}>
              <Chip label={t(`create.presets.${activePreset ?? 'balanced'}` as 'create.presets.draft', { defaultValue: activePreset ?? '' })}
                selected={resolution === null} onPress={() => setResolution(null)} />
              {RESOLUTION_PRESETS.map((r) => {
                const res = ratio ? sizeForResolution(r, ratio, wSpec, hSpec) : null;
                if (res && !res.supported && res.reason === 'below_min') return null;
                return <Chip key={r.id} label={r.id} selected={resolution === r.id} disabled={!res?.supported}
                  hint={res && !res.supported ? t('create.aboveNative') : undefined} onPress={() => setResolution(r.id)} />;
              })}
            </Row>
          </Section>
        ) : null}

        {showAspect && wSpec && hSpec ? (
          <Section title={t('create.aspect')}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              {inputRatio ? <Chip label={t('create.matchImage')} selected={aspectId === 'match'} onPress={() => setAspect('match')} /> : null}
              {ASPECT_RATIOS.map((a) => <Chip key={a.id} label={a.id} selected={aspectId === a.id} onPress={() => setAspect(a.id)} />)}
            </ScrollView>
          </Section>
        ) : null}

        {videoEdit && specs.strength ? <Section title={t('create.editStrength')}>
          <Stepper label={t('create.editStrength')} value={Number(overrides.strength ?? base.strength ?? 0.6)}
            min={Number(specs.strength.min ?? 0.2)} max={Number(specs.strength.max ?? 0.85)}
            step={Number(specs.strength.step ?? 0.05)} format={(v) => `${Math.round(v * 100)}%`}
            onChange={(v) => setOverrides({ ...overrides, strength: v })} error={errText('strength')} />
        </Section> : null}

        {mode === 'video' ? (
          <Section title={t('create.motion')}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              <Chip label={t('common.none')} selected={move === null} onPress={() => setMove(null)} />
              {CAMERA_MOVES.map((m) => <Chip key={m.id} label={t(`create.moves.${m.id}`)} selected={move === m.id} onPress={() => setMove(m.id)} />)}
            </ScrollView>
            {caps?.features.camera_control === 'prompt_only' ? <Text variant="caption" tone="tertiary">{t('create.motionHint')}</Text> : null}
          </Section>
        ) : null}

        {specs.batch_size ? (
          <Section title={t('create.count')}>
            <Row gap={8}>
              {Array.from({ length: Number(specs.batch_size.max ?? 1) }, (_, i) => i + 1).map((n) => (
                <Chip key={n} label={String(n)} selected={count === n} onPress={() => setCount(n)} />
              ))}
            </Row>
          </Section>
        ) : null}

        {caps?.features.seed ? (
          <Section title={t('create.seed')}>
            <Segmented value={seedMode} onChange={setSeedMode}
              options={[{ value: 'random', label: t('create.random'), icon: 'dice' }, { value: 'fixed', label: t('create.fixed') }]} />
            {seedMode === 'fixed' ? (
              <Row gap={8}>
                <View style={{ flex: 1 }}>
                  <Field value={seed} onChangeText={(v) => setSeed(v.replace(/[^0-9]/g, '').slice(0, 16))} keyboardType="number-pad"
                    accessibilityLabel={t('create.seed')} error={errText('seed')} />
                </View>
                <IconButton icon="dice" label={t('create.random')} onPress={() => setSeed(String(randomSeed()))} />
              </Row>
            ) : null}
          </Section>
        ) : null}

        <Section>
          <Button variant="ghost" compact icon="sliders" title={t('create.advanced')} onPress={() => setAdvanced(!advanced)} />
          {advanced ? (
            <View style={{ gap: 8 }}>
              {stepsSpec ? <Stepper label={t('create.steps')} value={Number(effective.steps ?? stepsSpec.default ?? 1)}
                min={Number(stepsSpec.min ?? 1)} max={Number(stepsSpec.max ?? 100)} step={Number(stepsSpec.step ?? 1)}
                onChange={(v) => setOverrides({ ...overrides, steps: v })} error={errText('steps')} /> : null}
              {cfgSpec ? <Stepper label={t('create.cfg')} value={Number(effective.cfg ?? cfgSpec.default ?? 1)}
                min={Number(cfgSpec.min ?? 0)} max={Number(cfgSpec.max ?? 20)} step={Number(cfgSpec.step ?? 0.5)}
                format={(v) => v.toFixed(1)} onChange={(v) => setOverrides({ ...overrides, cfg: v })} error={errText('cfg')} /> : null}
              {denoiseSpec ? <Stepper label={t('create.denoise')} value={Number(effective.denoise ?? denoiseSpec.default ?? 0.6)}
                min={Number(denoiseSpec.min ?? 0)} max={Number(denoiseSpec.max ?? 1)} step={Number(denoiseSpec.step ?? 0.05)}
                format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setOverrides({ ...overrides, denoise: v })} error={errText('denoise')} /> : null}
            </View>
          ) : null}
        </Section>

        {(errors.width || errors.height || errors.frames) ? (
          <Banner tone="warning" title={t('create.fixErrors')} body={[errText('width'), errText('height'), errText('frames')].filter(Boolean).join(' · ')} />
        ) : null}
        <View style={{ height: 72 }} />
      </Screen>

      <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 16, paddingTop: 10,
        paddingBottom: Platform.OS === 'ios' ? 10 : insets.bottom + 10, backgroundColor: c.bg, borderTopWidth: 1, borderTopColor: c.border, gap: 6 }}>
        <Row style={{ justifyContent: 'space-between' }}>
          <Text variant="caption" tone="secondary">
            {videoEdit ? t('create.editVideo') : shownW && shownH ? t('create.sizeInfo', { width: shownW, height: shownH }) : t('create.matchImage')}
          </Text>
          {mode === 'video' && !videoEdit && effFrames ? (
            <Text variant="caption" tone="secondary">
              {t('create.framesInfo', { frames: effFrames, seconds: secondsForFrames(effFrames, fps).toFixed(1), fps })}
            </Text>
          ) : null}
        </Row>
        <Button icon="sparkles" title={submitting ? t('create.submitting') : t('create.generate')} loading={submitting}
          disabled={!task || uploading || (mode === 'video' && !hasInput && !caps?.tasks.text_to_video)} onPress={() => void submit()} />
        {!task && hasInput ? <Text variant="caption" tone="warning" style={{ textAlign: 'center' }}>{t('errors.not_supported')}</Text> : null}
      </View>
    </KeyboardAvoidingView>
  );
}
