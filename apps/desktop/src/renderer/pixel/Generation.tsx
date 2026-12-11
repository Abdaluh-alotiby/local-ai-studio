import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { isTerminal } from '@las/core';
import type { PixelAsset, PixelJob, PixelQueue } from '@las/types';

import { errorText } from '../i18n';
import { api, qk, queryClient, toast, useStudio } from '../lib';
import { Button } from '../ui';
import type { Doc } from './raster';

export const pixelJobKey = (id: string) => ['pixel-jobs', id] as const;
type Facing = NonNullable<PixelQueue['continue_from']>['direction'];
const referenceFacings: Facing[] = ['front', 'front-left', 'left', 'back-left', 'back', 'back-right', 'right', 'front-right'];

export default function Generation({ project, document, asset, frameId, flush, review }: {
  project: string; document: Doc; asset: PixelAsset; frameId?: string; flush: () => Promise<void>;
  review: (item: PixelJob, media: string) => Promise<void>;
}) {
  const [model, setModel] = useState('');
  const [prompt, setPrompt] = useState('');
  const [count, setCount] = useState(2);
  const [motion, setMotion] = useState<'walk' | 'punch'>('walk');
  const [facing, setFacing] = useState<Facing | null>(null);
  const [removeBackground, setRemoveBackground] = useState(true);
  const [refs, setRefs] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const go = useStudio((s) => s.go);
  const models = useQuery({ queryKey: qk.models, queryFn: () => api.models() });
  const runtime = useQuery({ queryKey: ['pixel-runtime'], queryFn: () => api.pixelRuntime() });
  const candidates = useQuery({
    queryKey: pixelJobKey(project), queryFn: () => api.pixelJobs(project),
    refetchInterval: (q) => q.state.data?.items.some((item) => !isTerminal(item.job.status)) ? 2000 : false,
  });
  const ready = (models.data?.items ?? []).filter((item) => item.installed && item.tasks.includes('text_to_image'));
  const nativeSize = asset.width === asset.height && (asset.width === 16 || asset.width === 32);
  const anim = asset.kind === 'view' || asset.kind === 'animation';
  const nativeModel = anim ? 'pixelsprite-animgpt' : 'pixelsprite-canvas-v2';
  const selected = model || (nativeSize ? nativeModel : ready[0]?.id ?? '');
  const native = selected === nativeModel;
  const animation = native && anim;
  const installed = animation ? runtime.data?.anim_installed : runtime.data?.canvas_installed;
  const approvedMaster = document.assets.find((a) => a.id === asset.master_id && a.approved && a.kind === 'character');
  const canQueue = !!selected && (!native || (nativeSize && installed))
    && (animation ? !!asset.direction && !!approvedMaster : !!prompt.trim());
  const selectedRefs = document.theme.references.filter((item) => refs.includes(item.asset_id));
  const direction = facing ?? asset.direction ?? 'right';
  const canContinue = nativeSize && !asset.approved && (asset.kind === 'character' || anim);
  const frameNumber = asset.frames.findIndex((frame) => frame.id === frameId) + 1;
  const roomForContinuation = asset.frames.length <= 38;

  async function queue(continueFrame?: string) {
    if (busy || (continueFrame ? !canContinue || !roomForContinuation || !runtime.data?.anim_installed : !canQueue)) return;
    setBusy(true);
    try {
      await flush();
      const result = await api.generatePixel(project, continueFrame ? {
        asset_id: asset.id, model_id: 'pixelsprite-animgpt', motion,
        continue_from: { frame_id: continueFrame, direction, remove_background: removeBackground },
      } : { asset_id: asset.id, model_id: selected,
        prompt: animation ? '' : prompt.trim(), count: animation ? 1 : count,
        motion: animation ? asset.kind === 'view' ? 'view' : motion : null,
        reference_ids: animation ? [] : selectedRefs.map((item) => item.asset_id) });
      useStudio.getState().upsertJobs(result.items.map((item) => item.job));
      void queryClient.invalidateQueries({ queryKey: pixelJobKey(project) });
      void queryClient.invalidateQueries({ queryKey: qk.jobs });
    } catch (e) { toast(errorText(e), 'error'); }
    finally { setBusy(false); }
  }

  async function retry(item: PixelJob) {
    try {
      const next = await api.retryPixelJob(project, item.job.id);
      useStudio.getState().upsertJobs([next.job]);
      void candidates.refetch();
      void queryClient.invalidateQueries({ queryKey: qk.jobs });
    } catch (e) { toast(errorText(e), 'error'); }
  }

  return <section className="card pixel-generation">
    {canContinue && <div className="stack">
      <h2>Continue from frame {frameNumber}</h2>
      <p className="muted small">AnimGPT uses the selected sprite as its starting pose. Pick its current facing direction.</p>
      <label>Continuation motion <select value={motion} onChange={(e) => setMotion(e.target.value === 'punch' ? 'punch' : 'walk')}>
        <option value="walk">Walk</option><option value="punch">Punch</option>
      </select></label>
      <label>Reference facing <select value={direction} onChange={(e) =>
        setFacing(referenceFacings.find((value) => value === e.target.value) ?? null)}>
        {referenceFacings.map((value) => <option key={value} value={value}>{value.replace('-', ' ')}</option>)}
      </select></label>
      <label><span><input type="checkbox" checked={removeBackground} onChange={(e) =>
        setRemoveBackground(e.target.checked)} /> Remove flat background from model reference</span></label>
      <Button small variant="primary" disabled={!frameId || !roomForContinuation || !runtime.data?.anim_installed}
        loading={busy} onClick={() => void queue(frameId)}>Generate 10 more frames</Button>
      {runtime.data?.anim_installed === false && <p className="muted small">Install AnimGPT on the Studio PC to enable frame generation.</p>}
      {runtime.error && <p className="error small" role="alert">{errorText(runtime.error)}</p>}
      {!roomForContinuation && <p className="muted small">Leave room for 10 frames in the 48-frame timeline.</p>}
    </div>}
    <h2>Generate candidates</h2>
    <label>Image model <select aria-label="Image model" value={selected} onChange={(e) => setModel(e.target.value)}>
      {!nativeSize && !ready.length && <option value="">No installed image models</option>}
      {nativeSize && <option value={nativeModel}>{anim ? 'AnimGPT' : 'Canvas v2'} · native RGBA</option>}
      {ready.map((item) => <option key={item.id} value={item.id}>{item.name} · conversion</option>)}
    </select></label>
    {animation ? <>
      {asset.kind === 'animation' && <label>Motion <select value={motion} onChange={(e) => setMotion(e.target.value === 'punch' ? 'punch' : 'walk')}>
        <option value="walk">Walk · 8 frames</option><option value="punch">Punch · 8 frames</option>
      </select></label>}
      <p className="muted small">AnimGPT uses the approved humanoid master{asset.reference_id ? ' and approved view' : ''}.
        Select a facing direction in the asset editor. Motion is limited to the actions shown here.</p>
    </> : <>
      <label>Asset direction <textarea value={prompt} maxLength={1200} onChange={(e) => setPrompt(e.target.value)}
        placeholder="Describe the character, object, or scene artwork" /></label>
      <label>Candidates <select aria-label="Candidates" value={count} onChange={(e) => setCount(Number(e.target.value))}>
      {[1, 2, 3, 4].map((n) => <option key={n}>{n}</option>)}
      </select></label>
      <p className="muted small">{native ? `Canvas v2 draws directly at ${asset.width} × ${asset.height} RGBA.`
        : `Image conversion fits a model output to ${asset.width} × ${asset.height} pixels.`}
        {' '}This path uses written style and reference notes.</p>
      <details><summary>Style applied to this request</summary>
      <p>{[document.theme.description, document.theme.palette.join(', '), document.theme.lighting,
        document.theme.details, `Scale ${document.theme.pixel_scale}`].filter(Boolean).join(' · ')}</p>
      {document.theme.references.map((ref) => <label key={ref.asset_id}>
        <input type="checkbox" checked={refs.includes(ref.asset_id)} onChange={(e) =>
          setRefs(e.target.checked ? [...refs, ref.asset_id].slice(0, 10) : refs.filter((item) => item !== ref.asset_id))} />
        {document.assets.find((a) => a.id === ref.asset_id)?.name} · {ref.guide || 'No written guidance'}
      </label>)}
      </details></>}
    {native && <p className="muted small">Canvas v2 and AnimGPT weights are non-commercial.
      {installed === false ? ' Install this model on the Studio PC to enable generation.' : ''}</p>}
    <div className="pixel-controls"><Button small variant="primary" disabled={!canQueue}
      loading={busy} onClick={() => void queue()}>Queue candidates</Button>
      <Button small onClick={() => go('queue')}>Open shared queue</Button>
      {!ready.length && <Button small onClick={() => go('models')}>Open Models</Button>}</div>
    {candidates.error && <p className="error" role="alert">{errorText(candidates.error)}</p>}
    {(candidates.data?.items ?? []).map((item) => {
      const target = document.assets.find((a) => a.id === item.asset_id);
      const outputs = item.job.result_media_ids.filter((id) => !document.dismissed.includes(id));
      if (item.job.status === 'completed' && !outputs.length) return null;
      return <div className="pixel-job" key={item.job.id}>
        <strong>{target?.name ?? 'Former asset'} · {item.job.status.replaceAll('_', ' ')}</strong>
        {item.style_used && <p className="muted small">{item.style_used}</p>}
        {item.job.error && <p className="error small">{item.job.error.message}</p>}
        {item.job.status === 'completed' && !item.anchor_frame_id && outputs.map((media, i) =>
          <Button key={media} small onClick={() => void review(item, media)}>Review candidate {i + 1}</Button>)}
        {item.job.model_id === 'pixelsprite-animgpt' && item.job.status === 'completed' && outputs.length > 1 &&
          <Button small onClick={() => void review(item, '')}>{item.anchor_frame_id ? 'Review 10 new frames' : 'Review sequence'}</Button>}
        {['failed', 'cancelled', 'interrupted'].includes(item.job.status) &&
          <Button small onClick={() => void retry(item)}>Retry</Button>}
      </div>;
    })}
  </section>;
}
