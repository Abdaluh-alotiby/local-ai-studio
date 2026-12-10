import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { newIdempotencyKey } from '@las/api-client';
import {
  ASPECT_RATIOS, CAMERA_MOVES, RESOLUTION_PRESETS, applyCameraMove, cleanParams, emptyHistory,
  frameChoices, framesForDuration, isTerminal, nearestChoice, recordStep, resolveDefaults, secondsForFrames, sizeForAspect, sizeForResolution, waitForJob,
  isGenerationModel, specsFor, validateParams, type AspectRatio, type CameraMoveId, type ParamErrors, type Params, type StepHistory,
} from '@las/core';
import type { Capabilities, Job, Media, Model, ParamSpec, Task } from '@las/types';

import { MAX_UPLOAD_BYTES, MAX_VIDEO_UPLOAD_BYTES, UPLOAD_TYPES, VIDEO_UPLOAD_TYPES, mediaUrl } from '../../shared/contract';
import { JobCard, cancelJob } from '../components';
import { errorText } from '../i18n';
import { StudioError, api, isTyping, qk, toast, uploadFile, useStudio } from '../lib';
import { Banner, Button, Chip, Empty, Field, IconButton, Section, Segmented, Slider } from '../ui';

type Mode = 'image' | 'video';

/** The tasks this screen makes; the film tasks run only inside a film. */
type CreateTask = 'text_to_image' | 'image_to_image' | 'image_to_video' | 'text_to_video' | 'video_to_video';

export function chooseTask(caps: Capabilities, mode: Mode, hasInput: boolean): CreateTask | null {
  const has = (t: Task) => !!caps.tasks[t];
  if (mode === 'image') return hasInput ? (has('image_to_image') ? 'image_to_image' : null) : has('text_to_image') ? 'text_to_image' : null;
  return hasInput ? (has('image_to_video') ? 'image_to_video' : null) : has('text_to_video') ? 'text_to_video' : null;
}

const randomSeed = () => Math.floor(Math.random() * 2 ** 32);
const MEDIA_FILE = /^[0-9a-f-]{32,36}$/i; // a file dragged out of our own gallery is named <media id>.<ext>

export default function Create() {
  const { t } = useTranslation();
  const nav = useStudio((s) => s.params);
  const jobs = useStudio((s) => s.jobs);
  const focusJob = useStudio((s) => s.focusJob);
  const setStudio = useStudio((s) => s.set);
  const upsertJobs = useStudio((s) => s.upsertJobs);

  const [mode, setMode] = useState<Mode>(nav.mode ?? 'image');
  const [videoEdit, setVideoEdit] = useState(false);
  const [modelId, setModelId] = useState<string | null>(null);
  const [input, setInput] = useState<Media | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [negative, setNegative] = useState('');
  const [preset, setPreset] = useState<string | null>(null);
  const [aspect, setAspect] = useState('auto');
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
  const [attempted, setAttempted] = useState(false);
  const idemKey = useRef(newIdempotencyKey());
  const fileInput = useRef<HTMLInputElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const history = useRef<Record<string, StepHistory>>({});

  // ---- navigation params: inputId (use as input), fromJob (copy settings), mode -------------------
  useEffect(() => {
    if (nav.mode) setMode(nav.mode);
    if (nav.inputId) {
      void api.mediaItem(nav.inputId).then((m) => { setInput(m); setVideoEdit(m.kind === 'video'); setAspect('auto'); }).catch((e: unknown) => toast(errorText(e), 'error'));
    }
    if (nav.fromJob) {
      void api.job(nav.fromJob).then(async (j) => {
        const p = j.params as Params;
        setMode(j.task.endsWith('video') ? 'video' : 'image');
        setVideoEdit(j.task === 'video_to_video');
        setModelId(j.model_id);
        setPrompt(String(p.prompt ?? ''));
        setNegative(String(p.negative_prompt ?? ''));
        setPreset(j.preset ?? null);
        setSeedMode('random');
        const inputId = j.input_media_ids[0];
        setInput(inputId ? await api.mediaItem(inputId).catch(() => null) : null);
      }).catch((e: unknown) => toast(errorText(e), 'error'));
    }
    if (nav.jobId) setStudio({ focusJob: nav.jobId });
  }, [nav, setStudio]);

  const models = useQuery({ queryKey: qk.models, queryFn: () => api.models() });

  // ---- the prompt writer: the text in the box is the idea; the full prompt replaces it (Undo puts it back) ----
  const writer = (models.data?.items ?? []).find((x) => x.tasks.includes('prompt_expand'));
  const [writing, setWriting] = useState(false);
  async function writePrompt() {
    const idea = prompt.trim();
    if (!idea || writing) return;
    setWriting(true);
    try {
      const { job } = await api.expandPrompt({ idea, target: mode, ...(mode === 'video' && input?.kind === 'image' ? { input_media_id: input.id } : {}) });
      const done = await waitForJob((id) => api.job(id), job.id);
      const before = prompt;
      setPrompt(done.output_text ?? before);
      resetServerErrors();
      toast(t('create.written'), 'success', { label: t('common.undo'), run: () => setPrompt(before) });
    } catch (e) { toast(errorText(e), 'error'); } finally { setWriting(false); }
  }
  const recent = useQuery({ queryKey: qk.jobs, queryFn: () => api.jobs({ limit: 30 }) });
  useEffect(() => { if (recent.data) upsertJobs(recent.data.items); }, [recent.data, upsertJobs]);

  const installed = useMemo(() => (models.data?.items ?? [])
    .filter((m) => m.kind === mode && m.installed && m.capabilities &&
      (videoEdit ? m.tasks.includes('video_to_video') : isGenerationModel(m))), [models.data, mode, videoEdit]);
  const model: Model | undefined = installed.find((m) => m.id === modelId) ?? installed.find((m) => m.is_default) ?? installed[0];
  const caps = model?.capabilities ?? null;
  const hasInput = !!input;
  const task = caps ? videoEdit ? input?.kind === 'video' && caps.tasks.video_to_video ? 'video_to_video' : null
    : chooseTask(caps, mode, hasInput) : null;
  const specs: Record<string, ParamSpec> = caps && task ? specsFor(caps, task) : {};
  const presetIds = Object.keys(caps?.presets ?? {});
  const activePreset = preset && presetIds.includes(preset) ? preset : presetIds.includes('balanced') ? 'balanced' : (presetIds[0] ?? null);
  const base: Params = caps && task ? resolveDefaults(caps, task, activePreset) : {};

  const inputRatio: AspectRatio | null = input?.width && input.height ? { id: 'input', w: input.width, h: input.height } : null;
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
  const fps = Number(base.fps ?? specs.fps?.default ?? 24);
  const frames = mode === 'video' && duration && specs.frames ? framesForDuration(duration, fps, specs.frames).preset : null;
  const stops = specs.frames ? frameChoices(specs.frames) : [];
  const raw: Params = {
    ...overrides,
    prompt: mode === 'video' && move ? applyCameraMove(prompt, move) : prompt,
    ...(negative.trim() && caps?.supports_negative_prompt ? { negative_prompt: negative } : {}),
    ...(videoEdit ? {} : size ?? {}),
    ...(frames ? { frames } : {}),
    ...(specs.batch_size && count > 1 ? { batch_size: count } : {}),
    ...(seedMode === 'fixed' ? { seed: seed === '' ? '' : Number(seed) } : {}),
  };
  const effective: Params = { ...base, ...raw };
  const errors: ParamErrors = { ...(caps && task ? validateParams(caps, task, effective) : {}), ...serverErrors };
  const errText = (k: string) => (errors[k] && (attempted || errors[k] !== 'required')
    ? t(`create.errors.${errors[k]}`, { defaultValue: errors[k] }) : null);
  const resetServerErrors = () => { if (Object.keys(serverErrors).length) setServerErrors({}); };

  // ---- jobs shown on the canvas and in the session column ----------------------------------------
  const jobList = useMemo(() => Object.values(jobs).filter((j) => !j.task.startsWith('_') && j.task !== 'prompt_expand')
    .sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 14), [jobs]);
  const focused: Job | undefined = (focusJob ? jobs[focusJob] : undefined) ?? jobList.find((j) => !isTerminal(j.status))
    ?? jobList.find((j) => j.result_media_ids.length) ?? jobList[0];
  for (const j of jobList) {
    if (j.step != null && !isTerminal(j.status)) {
      history.current[j.id] = recordStep(history.current[j.id] ?? emptyHistory(), j.step, j.sampler_index, performance.now());
    }
  }

  async function useFile(file: File | undefined) {
    if (!file) return;
    const stem = file.name.replace(/\.[^.]+$/, '');
    if (MEDIA_FILE.test(stem)) {
      const own = await api.mediaItem(stem).catch(() => null);
      if (own && own.kind === (videoEdit ? 'video' : 'image')) { setInput(own); setAspect('auto'); return; }
    }
    const types: readonly string[] = videoEdit ? VIDEO_UPLOAD_TYPES : UPLOAD_TYPES;
    if (!types.includes(file.type) || file.size > (videoEdit ? MAX_VIDEO_UPLOAD_BYTES : MAX_UPLOAD_BYTES)) {
      toast(t('create.unsupportedFile'), 'error'); return;
    }
    setUploading(true);
    try {
      const m = await uploadFile({ name: file.name.slice(-200), type: file.type as (typeof UPLOAD_TYPES)[number] | (typeof VIDEO_UPLOAD_TYPES)[number], data: new Uint8Array(await file.arrayBuffer()) });
      setInput(m);
      setAspect('auto');
    } catch (e) {
      toast(errorText(e), 'error');
    } finally {
      setUploading(false);
    }
  }

  async function submit() {
    if (!caps || !task || !model || submitting) return;
    setAttempted(true);
    if (Object.keys(errors).length) { toast(t('create.fixErrors'), 'error'); return; }
    setSubmitting(true);
    try {
      const res = await api.createJob({
        task, model_id: model.id, preset: activePreset, params: cleanParams(caps, task, raw), input_media_ids: input ? [input.id] : [],
      }, idemKey.current);
      idemKey.current = newIdempotencyKey();
      setAttempted(false);
      upsertJobs([res.job]);
      setStudio({ focusJob: res.job.id });
      if (seedMode === 'random') setSeed(String(randomSeed()));
      toast(t('create.queued'), 'success');
    } catch (e) {
      if (e instanceof StudioError && e.code === 'invalid_parameters') setServerErrors(e.fieldErrors);
      toast(errorText(e), 'error'); // network errors keep the idempotency key: retrying never duplicates
    } finally {
      setSubmitting(false);
    }
  }

  // Ctrl+Enter generates (also from inside the prompt), Esc cancels the running job, Ctrl+V pastes an image.
  const submitRef = useRef(submit);
  submitRef.current = submit;
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void submitRef.current(); return; }
      if (e.key === 'Escape' && !document.querySelector('.modal')) {
        const j = focusedRef.current;
        if (j && !isTerminal(j.status)) { e.preventDefault(); void cancelJob(j, t); }
      }
      if (e.key === '/' && !isTyping(e)) { e.preventDefault(); promptRef.current?.focus(); }
    };
    const onPaste = (e: ClipboardEvent) => {
      const f = e.clipboardData?.files?.[0];
      if (f && f.type.startsWith('image/')) { e.preventDefault(); void useFile(f); }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('paste', onPaste);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('paste', onPaste); };
  }); // re-bound each render: cheap, and always sees the latest state

  const modeSwitch = (
    <Segmented<Mode> value={mode} onChange={(m) => { setMode(m); setVideoEdit(false); if (videoEdit) setInput(null); setModelId(null); setResolution(null); setDuration(null); setAspect('auto'); resetServerErrors(); }}
      options={[{ value: 'image', label: t('create.image'), icon: 'image' }, { value: 'video', label: t('create.video'), icon: 'video' }]} />
  );

  const showAspect = !videoEdit && (mode === 'image' || !hasInput || resolution !== null);
  const shownW = size?.width ?? (aspectId === 'match' ? null : Number(effective.width ?? 0));
  const shownH = size?.height ?? (aspectId === 'match' ? null : Number(effective.height ?? 0));
  const effFrames = Number(effective.frames ?? 0);

  return (
    <div className="create">
      <aside className="pane params" aria-label={t('nav.create')}>
        <div className="pane-scroll">
          {modeSwitch}
          {mode === 'video' ? <div className="chips"><Chip selected={videoEdit} onClick={() => {
            setVideoEdit(!videoEdit); setInput(null); setModelId(null); setDuration(null); setResolution(null);
            setAspect('auto'); resetServerErrors();
          }}>{t('create.editVideo')}</Chip></div> : null}
          {models.isLoading ? <div className="center"><span className="spinner big" /></div> : !installed.length ? (
            <Empty icon="models" title={t('create.noModels', { kind: t(mode === 'image' ? 'create.image' : 'create.video').toLowerCase() })}
              action={<Button variant="primary" onClick={() => useStudio.getState().go('models')}>{t('create.openModels')}</Button>} />
          ) : (
            <>
              {installed.length > 1 ? (
                <Section title={t('create.model')}>
                  <div className="chips">
                    {installed.map((m) => (
                      <Chip key={m.id} selected={m.id === model?.id}
                        onClick={() => { setModelId(m.id); setPreset(null); setResolution(null); setDuration(null); resetServerErrors(); }}>{m.name}</Chip>
                    ))}
                  </div>
                </Section>
              ) : null}

              <Section title={t(videoEdit ? 'create.chooseVideo' : 'create.input')}>
                <div className={`dropzone${dragOver ? ' over' : ''}${input ? ' filled' : ''}`}
                  onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDragOver(true); }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => { e.preventDefault(); setDragOver(false); void useFile(e.dataTransfer.files[0]); }}>
                  {input ? (
                    <div className="row">
                      <img className="input-thumb" src={mediaUrl(input.id, 'thumbnail')} alt="" />
                      <div className="grow small muted">
                        <div>{input.width && input.height ? `${input.width} × ${input.height}` : ''}</div>
                        <div>{mode === 'image' ? t('create.imageToImage') : ''}</div>
                      </div>
                      <IconButton icon="close" label={t('create.removeImage')} onClick={() => { setInput(null); setAspect('auto'); setResolution(null); }} />
                    </div>
                  ) : uploading ? <div className="row muted"><span className="spinner" />{t('create.uploading')}</div> : (
                    <div className="small muted">
                      {!videoEdit ? `${t('create.drop')} ` : null}<button type="button" className="link" onClick={() => fileInput.current?.click()}>{t('create.browse')}</button>
                      <div>{t('create.fromGallery')}</div>
                    </div>
                  )}
                  <input ref={fileInput} type="file" hidden accept={(videoEdit ? VIDEO_UPLOAD_TYPES : UPLOAD_TYPES).join(',')}
                    onChange={(e) => { void useFile(e.target.files?.[0]); e.target.value = ''; }} />
                </div>
                {videoEdit && !hasInput ? <div className="small muted">{t('create.editVideoHint')}</div>
                  : mode === 'video' && caps && !caps.tasks.text_to_video && !hasInput ? <div className="small warn">{t('create.needsImage')}</div>
                  : mode === 'video' && !hasInput ? <div className="small muted">{t('create.textToVideo')}</div> : null}
              </Section>

              <Section title={t('create.prompt')}>
                <Field error={errText('prompt')} hint={prompt.length > 3500 ? `${prompt.length} / 4000` : undefined}>
                  <textarea ref={promptRef} value={prompt} maxLength={4000} rows={5} autoFocus
                    placeholder={task === 'text_to_image' ? t('create.promptImage') : mode === 'video' ? t('create.promptVideo') : t('create.promptOptional')}
                    onChange={(e) => { setPrompt(e.target.value); resetServerErrors(); }} />
                </Field>
                <div className="row">
                  <Button small variant="ghost" icon="wand" loading={writing}
                    disabled={!prompt.trim() || !writer?.installed}
                    title={!writer?.installed ? t('create.writerMissing') : t('create.writeHint')}
                    onClick={() => void writePrompt()}>{writing ? t('create.writing') : t('create.write')}</Button>
                </div>
                {caps?.supports_negative_prompt ? (
                  <Field label={t('create.negative')} error={errText('negative_prompt')}>
                    <input value={negative} placeholder={t('create.negativeHint')} onChange={(e) => setNegative(e.target.value)} />
                  </Field>
                ) : null}
              </Section>

              {presetIds.length ? (
                <Section title={t('create.quality')}>
                  <div className="chips">
                    {presetIds.map((p) => (
                      <Chip key={p} selected={p === activePreset} onClick={() => { setPreset(p); setOverrides({}); resetServerErrors(); }}>
                        {t(`create.presets.${p}`, { defaultValue: p })}
                      </Chip>
                    ))}
                  </div>
                </Section>
              ) : null}

              {mode === 'video' && !videoEdit && stops.length > 1 ? (
                <Section title={t('create.duration')}>
                  {/* Stops are exactly the lengths this model accepts, so the range follows the selected model. */}
                  <Slider label={t('create.duration')} min={0} max={stops.length - 1} step={1}
                    value={nearestChoice(stops, frames ?? Number(base.frames ?? stops[0]))}
                    format={(i) => `${secondsForFrames(stops[i]!, fps).toFixed(1)} s`}
                    onChange={(i) => setDuration(secondsForFrames(stops[i]!, fps))} />
                  <div className="row between muted small">
                    <span>{`${secondsForFrames(stops[0]!, fps).toFixed(1)} s`}</span>
                    <span>{t('create.maxLength', { seconds: secondsForFrames(stops.at(-1)!, fps).toFixed(1) })}</span>
                  </div>
                </Section>
              ) : null}

              {videoEdit && specs.strength ? <Section title={t('create.editStrength')}>
                <Slider label={t('create.editStrength')} min={specs.strength.min ?? 0.2} max={specs.strength.max ?? 0.85}
                  step={specs.strength.step ?? 0.05} value={Number(overrides.strength ?? base.strength ?? 0.6)}
                  format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setOverrides({ ...overrides, strength: v })} />
              </Section> : null}
              {mode === 'video' && !videoEdit && wSpec && hSpec ? (
                <Section title={t('create.resolution')}>
                  <div className="chips">
                    <Chip selected={resolution === null} onClick={() => setResolution(null)}>
                      {t(`create.presets.${activePreset ?? 'balanced'}`, { defaultValue: activePreset ?? '' })}
                    </Chip>
                    {RESOLUTION_PRESETS.map((r) => {
                      const res = ratio ? sizeForResolution(r, ratio, wSpec, hSpec) : null;
                      if (res && !res.supported && res.reason === 'below_min') return null;
                      return <Chip key={r.id} selected={resolution === r.id} disabled={!res?.supported}
                        hint={res && !res.supported ? t('create.aboveNative') : undefined} onClick={() => setResolution(r.id)}>{r.id}</Chip>;
                    })}
                  </div>
                </Section>
              ) : null}

              {showAspect && wSpec && hSpec ? (
                <Section title={t('create.aspect')}>
                  <div className="chips">
                    {inputRatio ? <Chip selected={aspectId === 'match'} onClick={() => setAspect('match')}>{t('create.matchImage')}</Chip> : null}
                    {ASPECT_RATIOS.map((a) => <Chip key={a.id} selected={aspectId === a.id} onClick={() => setAspect(a.id)}>{a.id}</Chip>)}
                  </div>
                </Section>
              ) : null}

              {mode === 'video' ? (
                <Section title={t('create.motion')}>
                  <div className="chips">
                    <Chip selected={move === null} onClick={() => setMove(null)}>{t('common.none')}</Chip>
                    {CAMERA_MOVES.map((m) => <Chip key={m.id} selected={move === m.id} onClick={() => setMove(m.id)}>{t(`create.moves.${m.id}`)}</Chip>)}
                  </div>
                  {caps?.features.camera_control === 'prompt_only' ? <div className="small muted">{t('create.motionHint')}</div> : null}
                </Section>
              ) : null}

              {specs.batch_size ? (
                <Section title={t('create.count')}>
                  <div className="chips">
                    {Array.from({ length: Number(specs.batch_size.max ?? 1) }, (_, i) => i + 1).map((n) => (
                      <Chip key={n} selected={count === n} onClick={() => setCount(n)}>{String(n)}</Chip>
                    ))}
                  </div>
                </Section>
              ) : null}

              {caps?.features.seed ? (
                <Section title={t('create.seed')}>
                  <Segmented value={seedMode} onChange={setSeedMode}
                    options={[{ value: 'random', label: t('create.random'), icon: 'dice' }, { value: 'fixed', label: t('create.fixed') }]} />
                  {seedMode === 'fixed' ? (
                    <div className="row">
                      <Field error={errText('seed')}>
                        <input inputMode="numeric" aria-label={t('create.seed')} value={seed}
                          onChange={(e) => setSeed(e.target.value.replace(/[^0-9]/g, '').slice(0, 16))} />
                      </Field>
                      <IconButton icon="dice" label={t('create.random')} onClick={() => setSeed(String(randomSeed()))} />
                    </div>
                  ) : null}
                </Section>
              ) : null}

              <Section>
                <Button variant="ghost" small icon="sliders" onClick={() => setAdvanced(!advanced)} aria-expanded={advanced}>{t('create.advanced')}</Button>
                {advanced ? (
                  <div className="stack">
                    {specs.steps ? <Slider label={t('create.steps')} value={Number(effective.steps ?? specs.steps.default ?? 1)}
                      min={Number(specs.steps.min ?? 1)} max={Number(specs.steps.max ?? 100)} step={Number(specs.steps.step ?? 1)}
                      onChange={(v) => setOverrides({ ...overrides, steps: v })} error={errText('steps')} /> : null}
                    {specs.cfg ? <Slider label={t('create.cfg')} value={Number(effective.cfg ?? specs.cfg.default ?? 1)}
                      min={Number(specs.cfg.min ?? 0)} max={Number(specs.cfg.max ?? 20)} step={Number(specs.cfg.step ?? 0.5)}
                      format={(v) => v.toFixed(1)} onChange={(v) => setOverrides({ ...overrides, cfg: v })} error={errText('cfg')} /> : null}
                    {specs.denoise ? <Slider label={t('create.denoise')} value={Number(effective.denoise ?? specs.denoise.default ?? 0.6)}
                      min={Number(specs.denoise.min ?? 0)} max={Number(specs.denoise.max ?? 1)} step={Number(specs.denoise.step ?? 0.05)}
                      format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => setOverrides({ ...overrides, denoise: v })} error={errText('denoise')} /> : null}
                    <div className="small muted">{t('create.mask')}</div>
                  </div>
                ) : null}
              </Section>
              {(errors.width || errors.height || errors.frames) ? (
                <Banner tone="warning">{[errText('width'), errText('height'), errText('frames')].filter(Boolean).join(' · ')}</Banner>
              ) : null}
            </>
          )}
        </div>
        <footer className="pane-footer">
          <div className="row between small muted">
            <span>{videoEdit ? t('create.editVideo') : shownW && shownH ? t('create.sizeInfo', { width: shownW, height: shownH }) : t('create.matchImage')}</span>
            {mode === 'video' && !videoEdit && effFrames ? <span>{t('create.framesInfo', { frames: effFrames, seconds: secondsForFrames(effFrames, fps).toFixed(1), fps })}</span> : null}
          </div>
          <Button variant="primary" icon="sparkles" className="wide" loading={submitting} onClick={() => void submit()}
            disabled={!task || uploading || (mode === 'video' && !hasInput && !caps?.tasks.text_to_video)}>
            {submitting ? t('create.submitting') : t('create.generate')} <kbd>{t('create.shortcut')}</kbd>
          </Button>
        </footer>
      </aside>

      <main className="pane canvas">
        {focused ? (
          <JobCard job={focused} big history={history.current[focused.id]}
            onOpen={(id) => useStudio.getState().go('gallery', { mediaId: id })} />
        ) : <Empty icon="sparkles" title={t('create.noJob')} body={t('create.noJobHint')} />}
      </main>

      <aside className="pane session" aria-label={t('nav.queue')}>
        <div className="pane-scroll">
          {jobList.map((j) => (
            <div key={j.id} className={`session-item${focused?.id === j.id ? ' on' : ''}`}
              onClick={() => setStudio({ focusJob: j.id })}>
              <JobCard job={j} history={history.current[j.id]} onOpen={(id) => useStudio.getState().go('gallery', { mediaId: id })} />
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}
