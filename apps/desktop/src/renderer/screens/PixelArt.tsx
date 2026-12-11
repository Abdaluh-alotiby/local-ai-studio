import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { PixelAsset, PixelJob, PixelLayer, PixelProject } from '@las/types';

import { errorText } from '../i18n';
import { api, queryClient, useStudio } from '../lib';
import { Button } from '../ui';
import Editor, { PixelCanvas } from '../pixel/Editor';
import Generation, { pixelJobKey } from '../pixel/Generation';
import SceneEditor from '../pixel/Scene';
import {
  applyRegion, directions, id, importPixels, insertGeneratedFrames, kinds, newAsset, newFrame, newLayer, normalize,
  type AssetKind, type Doc, type Rect,
} from '../pixel/raster';
import '../pixel/pixel.css';

const projectKey = ['pixel-projects'] as const;
const projectWrites = new Map<string, Promise<void>>();
const defaults: Record<AssetKind, [number, number]> = {
  character: [32, 32], view: [32, 32], animation: [32, 32], background: [640, 384],
  tileset: [64, 64], prop: [24, 32], effect: [32, 32],
};
const formText = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

type Candidate = {
  label: string; asset: string; width: number; height: number; layer: PixelLayer;
  media?: string[]; revision?: number; sequence?: PixelLayer[]; motion?: string; anchor?: string;
};

export default function PixelArt() {
  const { t } = useTranslation();
  const go = useStudio((s) => s.go);
  const list = useQuery({ queryKey: projectKey, queryFn: () => api.pixelProjects() });
  const [project, setProject] = useState<PixelProject | null>(null);
  const [kind, setKind] = useState<AssetKind>('character');
  const [panel, setPanel] = useState<'editor' | 'scene'>('editor');
  const [frameId, setFrameId] = useState('');
  const [layerId, setLayerId] = useState('');
  const [selection, select] = useState<Rect | null>(null);
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [candidateFrame, setCandidateFrame] = useState(0);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const current = useRef<PixelProject | null>(null);
  const storedRevision = useRef(0);
  const initialized = useRef(false);
  const past = useRef<Doc[]>([]);
  const future = useRef<Doc[]>([]);
  const doc = project && normalize(project.document);
  const asset = doc?.assets.find((a) => a.id === doc.selected_asset_id);
  const frame = asset?.frames.find((f) => f.id === frameId) ?? asset?.frames[0];
  const layer = frame?.layers.find((l) => l.id === layerId) ?? frame?.layers.at(-1);
  const previous = past.current.flatMap((old) => {
    const match = old.assets.find((a) => a.id === asset?.id)?.frames.find((f) => f.id === frame?.id);
    return match && JSON.stringify(match) !== JSON.stringify(frame) ? [match] : [];
  }).at(-1);

  const adopt = useCallback((next: PixelProject) => {
    current.current = next;
    storedRevision.current = next.revision;
    past.current = [];
    future.current = [];
    setProject(next);
    setPanel('editor');
    setFrameId('');
    setLayerId('');
    select(null);
    setCandidate(null);
    setProblem('');
  }, []);

  const switchProject = useCallback(async (key: string) => {
    setBusy(true);
    try {
      if (current.current) await projectWrites.get(current.current.id);
      await projectWrites.get(key);
      adopt(await api.openPixelProject(key));
    } catch (e) { setProblem(errorText(e)); }
    finally { setBusy(false); }
  }, [adopt]);

  useEffect(() => {
    if (!list.data || initialized.current) return;
    initialized.current = true;
    const last = list.data.active ?? list.data.items[0]?.id;
    if (last) void switchProject(last);
  }, [list.data, switchProject]);

  function save(next: Doc, { remember = true, name }: { remember?: boolean; name?: string } = {}) {
    const base = current.current;
    if (!base) return;
    if (remember) {
      past.current = [...past.current.slice(-29), normalize(base.document)];
      future.current = [];
    }
    const optimistic = { ...base, name: name ?? base.name, document: next };
    current.current = optimistic;
    setProject(optimistic);
    setSaving(true);
    setProblem('');
    const previousWrite = projectWrites.get(base.id);
    const write = (previousWrite?.catch(() => undefined) ?? Promise.resolve()).then(async () => {
      const saved = await api.savePixelProject(base.id, { revision: storedRevision.current, name: optimistic.name, document: next });
      storedRevision.current = saved.revision;
      if (current.current === optimistic) { current.current = saved; setProject(saved); }
      if (name) void queryClient.invalidateQueries({ queryKey: projectKey });
    });
    projectWrites.set(base.id, write);
    void write.catch((e: unknown) => { setProblem(errorText(e)); }).finally(() => {
      if (projectWrites.get(base.id) !== write) return;
      setSaving(false);
      void write.then(() => {
        if (projectWrites.get(base.id) === write) projectWrites.delete(base.id);
      }, () => { /* keep the failed promise until the user retries the save */ });
    });
  }

  function openAsset(key: string) {
    if (!doc) return;
    select(null);
    setFrameId('');
    setLayerId('');
    setCandidate(null);
    setPanel('editor');
    save({ ...doc, selected_asset_id: key }, { remember: false });
  }

  function editAsset(next: PixelAsset) {
    if (doc) save({ ...doc, assets: doc.assets.map((a) => a.id === next.id ? next : a) });
  }

  function createAsset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!doc) return;
    const form = new FormData(event.currentTarget);
    const next = newAsset(formText(form, 'asset') || kind, kind, Number(form.get('width')), Number(form.get('height')));
    save({ ...doc, assets: [...doc.assets, next], selected_asset_id: next.id });
    setFrameId('');
    setLayerId('');
    setCandidate(null);
    select(null);
    setPanel('editor');
    event.currentTarget.reset();
  }

  async function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const name = formText(new FormData(formElement), 'project');
    if (!name) return;
    setBusy(true);
    try {
      if (current.current) await projectWrites.get(current.current.id);
      adopt(await api.createPixelProject(name));
      formElement.reset();
      void list.refetch();
    } catch (e) { setProblem(errorText(e)); }
    finally { setBusy(false); }
  }

  function saveTheme(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!doc) return;
    const form = new FormData(event.currentTarget);
    const palette = [...new Set(formText(form, 'palette').split(/[\s,]+/).filter(Boolean))];
    if (palette.length > 32 || palette.some((value) => !/^#[0-9a-f]{6}$/i.test(value))) {
      setProblem('Enter up to 32 colours as six-digit hex values, for example #27a17b.');
      return;
    }
    save({ ...doc, theme: {
      ...doc.theme, description: formText(form, 'description'), palette, pixel_scale: Number(form.get('scale')),
      lighting: formText(form, 'lighting'), details: formText(form, 'details'),
    } });
  }

  function cloneAsset(approve: boolean) {
    if (!doc || !asset) return;
    const next = { ...asset, id: id(), approved: approve, name: approve ? asset.name : `${asset.name.slice(0, 90)} copy`,
      frames: asset.frames.map((f) => ({ ...f, id: id() })) };
    if (approve) { past.current = []; future.current = []; }
    save({ ...doc, assets: [...doc.assets, next], selected_asset_id: next.id }, { remember: !approve });
    select(null);
  }

  async function queueDirections(motion: 'view' | 'walk') {
    if (!doc || !project || !asset || !asset.approved || asset.kind !== 'character') return;
    setBusy(true);
    const label = motion === 'view' ? 'view' : 'walk';
    const drafts = directions.map((direction) => {
      const draft = newAsset(`${asset.name.slice(0, 75)} · ${direction} ${label}`,
        motion === 'view' ? 'view' : 'animation', asset.width, asset.height);
      draft.direction = direction;
      draft.master_id = asset.id;
      draft.pivot = asset.pivot;
      draft.animation = motion === 'walk' ? 'walk' : null;
      if (motion === 'walk') {
        draft.reference_id = doc.assets.findLast((a) => a.approved && a.kind === 'view' &&
          a.direction === direction && a.master_id === asset.id)?.id ?? null;
      }
      return draft;
    });
    try {
      const runtime = await api.pixelRuntime();
      if (!runtime.anim_installed) throw new Error('Install AnimGPT on the Studio PC first.');
      const latest = current.current?.id === project.id ? normalize(current.current.document) : undefined;
      if (!latest) throw new Error('The active project changed.');
      save({ ...latest, assets: [...latest.assets, ...drafts], selected_asset_id: drafts[0]?.id ?? latest.selected_asset_id });
      await flush();
      let queued = 0;
      const errors: string[] = [];
      for (const draft of drafts) {
        try {
          const result = await api.generatePixel(project.id, { asset_id: draft.id, model_id: 'pixelsprite-animgpt', motion });
          useStudio.getState().upsertJobs(result.items.map((item) => item.job));
          queued++;
        } catch (e) { errors.push(`${draft.direction}: ${errorText(e)}`); }
      }
      void queryClient.invalidateQueries({ queryKey: pixelJobKey(project.id) });
      if (errors.length) setProblem(`${queued} of four jobs queued. ${errors.join(' · ')}`);
    } catch (e) { setProblem(errorText(e)); }
    finally { setBusy(false); }
  }

  function undo(redo: boolean) {
    if (!doc) return;
    const source = redo ? future.current : past.current;
    const target = redo ? past.current : future.current;
    const next = source.pop();
    if (next) { target.push(doc); save(next, { remember: false }); }
  }

  const flush = async () => { if (project) await projectWrites.get(project.id); };

  async function exportZip(key?: string) {
    if (!project) return;
    try {
      await flush();
      const { archive } = await api.exportPixel(project.id, key);
      const bytes = Uint8Array.from(atob(archive), (character) => character.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${(key ? asset?.name : project.name)?.replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 70) || 'pixel-export'}.zip`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { setProblem(errorText(e)); }
  }

  async function fromFile(file: File, conversion: boolean) {
    if (!asset || !project) return;
    try {
      const raster = await importPixels(file, asset.width, asset.height, conversion);
      if (current.current?.id !== project.id || current.current.document.selected_asset_id !== asset.id) return;
      setCandidate({ label: raster.name, asset: asset.id, width: asset.width, height: asset.height, layer: raster });
    } catch (e) { setProblem(errorText(e)); }
  }

  async function review(item: PixelJob, media: string) {
    if (!project || !doc) return;
    try {
      const outputs = media ? [media] : item.job.result_media_ids;
      const rasters = await Promise.all(outputs.map((out) => api.pixelCandidate(project.id, item.job.id, out)));
      if (current.current?.id !== project.id) return;
      const raster = rasters[0];
      if (!raster) return;
      const target = doc.assets.find((a) => a.id === item.asset_id);
      if (target && target.id !== asset?.id) openAsset(target.id);
      const sequence = rasters.map((r) => newLayer('Candidate', r.rgba));
      const first = sequence[0];
      if (!first) return;
      setCandidateFrame(0);
      setCandidate({ ...raster, asset: item.asset_id, label: media ? 'Generated candidate' : 'Generated sequence',
        layer: first, sequence: media ? undefined : sequence, media: outputs, revision: item.base_revision,
        anchor: item.anchor_frame_id ?? undefined,
        motion: item.job.params.motion === 2 ? 'punch' : item.job.params.motion === 1 ? 'walk' : undefined });
    } catch (e) { setProblem(errorText(e)); }
  }

  function finishCandidate(mode: 'discard' | 'new' | 'frame' | 'layer' | 'replace' | 'region' | 'sequence' | 'continue') {
    if (!doc || !candidate) return;
    const dismissed = [...new Set([...doc.dismissed, ...(candidate.media ?? [])])];
    const picked = candidate.sequence?.[candidateFrame] ?? candidate.layer;
    const target = doc.assets.find((a) => a.id === candidate.asset);
    let assets = doc.assets, selected = doc.selected_asset_id;
    if (mode === 'continue') {
      if (!target || !candidate.anchor || !candidate.sequence) return;
      const continued = insertGeneratedFrames(target, candidate.anchor, candidate.sequence);
      if (!continued) {
        setProblem('The reference frame is unavailable or the timeline has fewer than 10 open slots.');
        return;
      }
      assets = assets.map((item) => item.id === target.id ? continued : item);
      setFrameId(candidate.anchor);
    } else if (mode === 'new') {
      const copy = newAsset(`${(target?.name ?? 'Sprite').slice(0, 85)} candidate`, target?.kind ?? 'prop',
        candidate.width, candidate.height);
      copy.frames = (candidate.sequence ?? [picked]).map((pixels) => newFrame([pixels]));
      if (target) {
        copy.pivot = target.pivot;
        copy.direction = target.direction;
        copy.animation = candidate.motion ?? target.animation;
        copy.master_id = target.master_id;
        copy.reference_id = target.reference_id;
      }
      assets = [...assets, copy];
      selected = copy.id;
    } else if (mode !== 'discard') {
      if (!target || target.approved || !frame || !layer) return;
      const layers = mode === 'replace' ? [picked] : mode === 'layer' ? [...frame.layers, picked]
        : selection ? frame.layers.map((l) => l.id === layer.id
          ? applyRegion(l, picked, target.width, target.height, selection) : l) : frame.layers;
      const frames = mode === 'sequence' && candidate.sequence ? candidate.sequence.map((pixels) => newFrame([pixels]))
        : mode === 'frame' ? [...target.frames, newFrame([picked])]
          : target.frames.map((f) => f.id === frame.id ? { ...f, layers } : f);
      assets = assets.map((a) => a.id === target.id ? { ...a, frames,
        animation: mode === 'sequence' ? candidate.motion ?? a.animation : a.animation } : a);
    }
    save({ ...doc, assets, selected_asset_id: selected, dismissed });
    setCandidate(null);
  }

  const editableCandidate = !!candidate && asset?.id === candidate.asset && !asset.approved;
  const reference = doc?.assets.find((a) => a.id === (asset?.reference_id ?? asset?.master_id));
  const pickedCandidate = candidate?.sequence?.[candidateFrame] ?? candidate?.layer;
  const contextualLayers = editableCandidate && selection && frame && layer && pickedCandidate
    ? frame.layers.map((item) => item.id === layer.id
      ? applyRegion(item, pickedCandidate, asset.width, asset.height, selection) : item)
    : null;

  return <div className="screen pixel-workspace">
    <header className="toolbar">
      <Button small onClick={() => go('more')}>Back to More</Button>
      <h1>{t('nav.pixel')}</h1><div className="grow" />
      {project && <><span role="status" className="muted">{saving ? 'Saving…' : problem ? 'Check project status' : 'Saved locally'}</span>
        <Button small disabled={saving || !doc?.assets.length} onClick={() => void exportZip()}>Export project ZIP</Button></>}
    </header>
    <div className="pixel-layout">
      <aside className="pixel-library stack">
        <form onSubmit={(e) => void createProject(e)} className="stack">
          <label>New project <input name="project" required maxLength={100} placeholder="Project name" /></label>
          <Button small variant="primary" type="submit" disabled={busy}>Create project</Button>
        </form>
        {list.error && <p className="error">{errorText(list.error)}</p>}
        {(list.data?.items ?? []).map((item) => <Button key={item.id} small disabled={busy}
          variant={project?.id === item.id ? 'primary' : undefined}
          onClick={() => void switchProject(item.id)}>{project?.id === item.id ? project.name : item.name}</Button>)}
        {doc && project && <><form key={project.id} className="stack" onSubmit={(e) => {
          e.preventDefault();
          const name = formText(new FormData(e.currentTarget), 'rename');
          if (name && name !== project.name) save(doc, { name, remember: false });
        }}><label>Project name <input name="rename" defaultValue={project.name} required maxLength={100} /></label>
          <Button small type="submit">Rename project</Button>
        </form>
        <hr />
        <h2>Assets</h2>
        {doc.assets.map((item) => <Button key={item.id} small variant={asset?.id === item.id ? 'primary' : undefined}
          onClick={() => openAsset(item.id)}>{item.approved ? '✓ ' : ''}{item.name}</Button>)}
        <form onSubmit={createAsset} className="stack">
          <label>Asset name <input name="asset" required maxLength={100} placeholder="Asset name" /></label>
          <label>Asset type <select aria-label="Asset type" value={kind} onChange={(e) => {
            const next = kinds.find((k) => k === e.target.value); if (next) setKind(next);
          }}>
            {kinds.map((k) => <option key={k}>{k}</option>)}</select></label>
          <div key={kind} className="pixel-controls">
            <label>Width <input name="width" type="number" min={1} max={1024} required defaultValue={defaults[kind][0]} /></label>
            <label>Height <input name="height" type="number" min={1} max={1024} required defaultValue={defaults[kind][1]} /></label>
          </div>
          <Button small type="submit">Create blank asset</Button>
        </form></>}
      </aside>
      <main className="pixel-main stack">
        {problem && <div role="alert" className="card error">{problem}
          {doc && projectWrites.has(project?.id ?? '') &&
            <Button small onClick={() => save(doc, { remember: false })}>Retry save</Button>}</div>}
        {!project || !doc ? <p className="muted">{busy ? 'Opening project…' : 'Create a project to start drawing.'}</p> : <>
          <div className="pixel-controls">
            <Button small variant={panel === 'editor' ? 'primary' : undefined} onClick={() => setPanel('editor')}>Asset editor</Button>
            <Button small variant={panel === 'scene' ? 'primary' : undefined} onClick={() => setPanel('scene')}>Test scene</Button>
            <Button small disabled={!past.current.length} onClick={() => undo(false)}>Undo</Button>
            <Button small disabled={!future.current.length} onClick={() => undo(true)}>Redo</Button>
          </div>
          {panel === 'scene' ? <SceneEditor scene={doc.scene} assets={doc.assets}
            change={(scene) => save({ ...doc, scene })} open={openAsset} /> : <>
            {asset && frame && layer ? <section className="card">
              <div className="pixel-controls"><h2>{asset.name}</h2><span className="muted">{asset.width} × {asset.height}
                {asset.approved ? ' · Approved snapshot' : ''}</span>
                <Button small disabled={saving} onClick={() => void exportZip(asset.id)}>Export asset ZIP</Button>
                {asset.approved ? <Button small onClick={() => cloneAsset(false)}>Duplicate to edit</Button>
                  : <Button small onClick={() => cloneAsset(true)}>Approve snapshot</Button>}
              </div>
              {asset.approved && !doc.theme.references.some((ref) => ref.asset_id === asset.id) &&
                <Button small onClick={() => save({ ...doc, theme: { ...doc.theme,
                  references: [...doc.theme.references, { asset_id: asset.id, guide: '' }] } })}>Pin as theme reference</Button>}
              {asset.approved && asset.kind === 'character' && asset.width === asset.height && [16, 32].includes(asset.width) &&
                <div className="pixel-controls">
                  <Button small disabled={busy || saving} onClick={() => void queueDirections('view')}>Generate four views</Button>
                  <Button small disabled={busy || saving} onClick={() => void queueDirections('walk')}>Queue four walks</Button>
                </div>}
              {!asset.approved && <div className="pixel-controls">
                <label>Import sprite <input type="file" accept="image/png,image/webp" onChange={(e) => {
                  const file = e.target.files?.[0]; if (file) void fromFile(file, false); e.target.value = '';
                }} /></label>
                <label>Photo conversion <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => {
                  const file = e.target.files?.[0]; if (file) void fromFile(file, true); e.target.value = '';
                }} /></label>
              </div>}
              {(asset.kind === 'view' || asset.kind === 'animation') && <div className="pixel-controls">
                <label>Approved master <select value={asset.master_id ?? ''} disabled={asset.approved}
                  onChange={(e) => editAsset({ ...asset, master_id: e.target.value || null, reference_id: null })}>
                  <option value="">Choose a master</option>{doc.assets.filter((a) => a.kind === 'character' && a.approved && a.width === asset.width && a.height === asset.height)
                    .map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select></label>
                <label>Direction <select value={asset.direction ?? ''} disabled={asset.approved} onChange={(e) =>
                  editAsset({ ...asset, direction: directions.find((d) => d === e.target.value) ?? null, reference_id: null })}>
                  <option value="">Choose direction</option>{directions.map((d) => <option key={d}>{d}</option>)}</select></label>
                {asset.kind === 'animation' && <><label>Animation name <input key={asset.id} defaultValue={asset.animation ?? ''}
                  disabled={asset.approved} maxLength={80} onBlur={(e) => editAsset({ ...asset, animation: e.target.value.trim() || null })} /></label>
                <label>Approved view <select value={asset.reference_id ?? ''} disabled={asset.approved}
                  onChange={(e) => editAsset({ ...asset, reference_id: e.target.value || null })}>
                  <option value="">Use master reference</option>{doc.assets.filter((a) => a.kind === 'view' && a.approved &&
                    a.master_id === asset.master_id && a.direction === asset.direction)
                    .map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label></>}
              </div>}
              {asset.kind === 'tileset' && <div className="pixel-controls">{(['tile_width', 'tile_height'] as const).map((field) =>
                <label key={field}>{field.replace('_', ' ')} <input type="number" min={1} max={field === 'tile_width' ? asset.width : asset.height}
                  defaultValue={asset[field]} key={asset.id} disabled={asset.approved} onBlur={(e) => {
                    if (e.target.validity.valid && e.target.value) editAsset({ ...asset, [field]: e.target.valueAsNumber });
                  }} /></label>)}</div>}
              <Editor key={asset.id} asset={asset} frame={frame} layer={layer} selection={selection}
                onSelect={select} onChange={editAsset} onFrame={setFrameId} onLayer={setLayerId}
                previous={previous} reference={reference} palette={doc.theme.palette} />
            </section> : <p className="muted">Create a blank canvas or choose an existing asset.</p>}
            {candidate && <section className="card">
              <h2>{candidate.label}</h2>
              {candidate.revision !== undefined && candidate.revision < project.revision &&
                <p className="muted">The project changed after this job started. Review the current frame before applying.</p>}
              <div className="pixel-comparison">
                {asset?.id === candidate.asset && frame && <figure><PixelCanvas width={asset.width} height={asset.height}
                  layers={frame.layers} label="Current asset" /><figcaption>Current</figcaption></figure>}
                <figure><PixelCanvas width={candidate.width} height={candidate.height}
                  layers={[candidate.sequence?.[candidateFrame] ?? candidate.layer]}
                  label="Candidate pixels" /><figcaption>Candidate</figcaption></figure>
                {contextualLayers && <figure><PixelCanvas width={candidate.width} height={candidate.height}
                  layers={contextualLayers} label="Selected change in context" /><figcaption>Selection in context</figcaption></figure>}
              </div>
              {candidate.sequence && <div className="pixel-controls">{candidate.sequence.map((pixels, i) => <Button
                key={pixels.id} small variant={i === candidateFrame ? 'primary' : undefined} onClick={() => setCandidateFrame(i)}>
                Frame {i + 1}</Button>)}</div>}
              <div className="pixel-controls">
                <Button small onClick={() => finishCandidate('discard')}>Discard</Button>
                {candidate.anchor ? <Button small variant="primary" disabled={!editableCandidate}
                  onClick={() => finishCandidate('continue')}>Insert 10 frames after reference</Button> : <>
                  <Button small variant="primary" onClick={() => finishCandidate('new')}>Save as new asset</Button>
                  <Button small disabled={!editableCandidate || asset.frames.length >= 48}
                    onClick={() => finishCandidate('frame')}>Insert as frame</Button>
                  <Button small disabled={!editableCandidate || !frame || frame.layers.length >= 12}
                    onClick={() => finishCandidate('layer')}>Insert as layer</Button>
                  <Button small disabled={!editableCandidate} onClick={() => finishCandidate('replace')}>Replace frame</Button>
                  {candidate.sequence && <Button small disabled={!editableCandidate}
                    onClick={() => finishCandidate('sequence')}>Replace this sequence</Button>}
                  <Button small disabled={!editableCandidate || !selection}
                    onClick={() => finishCandidate('region')}>Apply inside selection</Button>
                </>}
              </div>
            </section>}
          </>}
        </>}
      </main>
      {project && doc && <aside className="pixel-inspector stack">
        <form key={project.id} onSubmit={saveTheme} className="card">
          <h2>Project style guide</h2>
          <label>Theme <textarea name="description" maxLength={900} defaultValue={doc.theme.description} /></label>
          <label>Palette <input name="palette" defaultValue={doc.theme.palette.join(', ')} placeholder="#27a17b, #241a32" /></label>
          <label>Pixel scale <input name="scale" type="number" min={1} max={32} required defaultValue={doc.theme.pixel_scale} /></label>
          <label>Lighting <input name="lighting" maxLength={180} defaultValue={doc.theme.lighting} /></label>
          <label>Outlines, shading, texture, proportions <textarea name="details" maxLength={400} defaultValue={doc.theme.details} /></label>
          <Button small type="submit">Save style guide</Button>
        </form>
        {doc.theme.references.map((ref) => <section className="card" key={ref.asset_id}>
          <h3>{doc.assets.find((a) => a.id === ref.asset_id)?.name}</h3>
          <label>What this reference guides <textarea maxLength={300} defaultValue={ref.guide} onBlur={(e) => {
            if (e.target.value !== ref.guide) save({ ...doc, theme: { ...doc.theme,
              references: doc.theme.references.map((r) => r.asset_id === ref.asset_id ? { ...r, guide: e.target.value } : r) } });
          }} /></label>
          <Button small onClick={() => save({ ...doc, theme: { ...doc.theme,
            references: doc.theme.references.filter((r) => r.asset_id !== ref.asset_id) } })}>Unpin</Button>
        </section>)}
        {asset && <Generation key={asset.id} project={project.id} asset={asset} frameId={frame?.id}
          document={doc} flush={flush} review={review} />}
      </aside>}
    </div>
  </div>;
}
