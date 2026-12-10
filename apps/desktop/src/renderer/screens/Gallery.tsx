import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { newIdempotencyKey } from '@las/api-client';
import {
  EMPTY_EXPANSION, expandAllowed, formatBytes, frameChoices, hasExpansion, isExpandModel, isExtractModel, isFixModel,
  isTryOnModel, nearestChoice, type ExpandSides,
} from '@las/core';
import type { Media } from '@las/types';

import { MAX_UPLOAD_BYTES, UPLOAD_TYPES, mediaUrl } from '../../shared/contract';
import { MediaThumb } from '../components';
import { ExpandCanvas } from '../ExpandCanvas';
import { errorText } from '../i18n';
import { api, confirmDialog, isTyping, mediaCall, qk, toast, uploadFile, useGpuTight, useStudio } from '../lib';
import { Button, Chip, Empty, IconButton, Modal, Segmented, Slider } from '../ui';

type Filter = 'all' | 'images' | 'videos' | 'favorites' | 'uploads' | 'trash';

function filterQuery(f: Filter, q: string) {
  return {
    kind: f === 'images' ? 'image' as const : f === 'videos' ? 'video' as const : undefined,
    favorite: f === 'favorites' ? true : undefined,
    role: f === 'uploads' ? 'input' as const : f === 'trash' ? 'all' as const : 'output' as const,
    trashed: f === 'trash' ? true : undefined,
    q: q.trim() || undefined,
    limit: 60,
  };
}

export default function Gallery() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const nav = useStudio((s) => s.params);
  const local = useStudio((s) => s.conn?.mode === 'local');
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [viewer, setViewer] = useState<string | null>(null);
  const [compare, setCompare] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const anchor = useRef<number | null>(null);

  useEffect(() => { const h = setTimeout(() => setDebounced(search), 250); return () => clearTimeout(h); }, [search]);
  useEffect(() => { if (nav.mediaId) setViewer(nav.mediaId); }, [nav]);

  const list = useInfiniteQuery({
    queryKey: [...qk.media, filter, debounced],
    queryFn: ({ pageParam }) => api.media({ ...filterQuery(filter, debounced), cursor: pageParam ?? undefined }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? null,
  });
  const items: Media[] = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const trash = filter === 'trash';

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (viewer || isTyping(e) || document.querySelector('.modal')) return;
      if ((e.ctrlKey && e.key.toLowerCase() === 'f') || e.key === '/') { e.preventDefault(); searchRef.current?.focus(); }
      if (e.key === 'Escape' && selected.length) setSelected([]);
      if (e.key === 'Delete' && selected.length) void (trash ? purgeMany(selected) : removeMany(selected));
      if (e.ctrlKey && e.key.toLowerCase() === 'a') { e.preventDefault(); setSelected(items.map((m) => m.id)); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  function click(e: React.MouseEvent, i: number, id: string) {
    if (e.shiftKey && anchor.current !== null) {
      const [a, b] = [Math.min(anchor.current, i), Math.max(anchor.current, i)];
      setSelected([...new Set([...selected, ...items.slice(a, b + 1).map((m) => m.id)])]);
      return;
    }
    anchor.current = i;
    if (e.ctrlKey || e.metaKey || selected.length || trash) { // in the trash a click selects: there is no viewer
      setSelected(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
    } else {
      setViewer(id);
    }
  }

  async function removeMany(ids: string[]) {
    const ok = await confirmDialog({ title: t('gallery.deleteConfirm', { count: ids.length }), body: t('gallery.deleteHint'), confirm: t('common.delete'), danger: true });
    if (!ok) return;
    try {
      const r = await api.batchDelete(ids);
      toast(t('gallery.deleted', { count: r.deleted.length }), 'success', { label: t('common.undo'), run: () => void undo(r.deleted) });
      setSelected([]);
      setViewer(null);
      void qc.invalidateQueries({ queryKey: qk.media });
    } catch (e) { toast(errorText(e), 'error'); }
  }

  /** Undo for removeMany: bring the pictures and videos back out of the trash. */
  async function undo(ids: string[]) {
    try {
      const r = await api.restoreMedia(ids);
      toast(t('gallery.restored', { count: r.restored.length }), 'success');
      setSelected([]);
      void qc.invalidateQueries({ queryKey: qk.media });
    } catch (e) { toast(errorText(e), 'error'); }
  }

  /** Delete permanently: out of the studio for good; Windows keeps the files in the PC's Recycle Bin. */
  async function purgeMany(ids: string[]) {
    const ok = await confirmDialog({ title: t('gallery.purgeConfirm', { count: ids.length }), body: t('gallery.purgeHint'),
      confirm: t('gallery.purge'), danger: true });
    if (!ok) return;
    try {
      const r = await api.purgeMedia(ids);
      if (r.purged.length) toast(t('gallery.purged', { count: r.purged.length }), 'success');
      if (r.skipped.length) toast(t('gallery.purgeSkipped', { count: r.skipped.length }), 'error');
      setSelected([]);
      void qc.invalidateQueries({ queryKey: qk.media });
    } catch (e) { toast(errorText(e), 'error'); }
  }

  const filters:{ value: Filter; label: string }[] = [
    { value: 'all', label: t('gallery.all') }, { value: 'images', label: t('gallery.images') }, { value: 'videos', label: t('gallery.videos') },
    { value: 'favorites', label: t('gallery.favorites') }, { value: 'uploads', label: t('gallery.uploads') },
    { value: 'trash', label: t('gallery.trash') },
  ];
  const compareItems = items.filter((m) => selected.includes(m.id));

  return (
    <div className="screen gallery">
      <header className="toolbar">
        <Segmented value={filter} onChange={(f) => { setFilter(f); setSelected([]); }} options={filters} />
        <input ref={searchRef} className="search" type="search" placeholder={t('gallery.search')} value={search}
          onChange={(e) => setSearch(e.target.value)} aria-label={t('gallery.search')} />
        <div className="grow" />
        {trash ? (
          <>
            {selected.length ? <span className="muted small">{t('common.selected', { count: selected.length })}</span> : null}
            <Button small variant="primary" icon="undo" disabled={!selected.length} onClick={() => void undo(selected)}>{t('gallery.restore')}</Button>
            <Button small variant="danger" icon="trash" disabled={!selected.length} title={t('gallery.purgeHint')}
              onClick={() => void purgeMany(selected)}>{t('gallery.purge')}</Button>
            {selected.length ? <Button small variant="ghost" onClick={() => setSelected([])}>{t('common.clear')}</Button>
              : items.length ? <Button small variant="ghost" onClick={() => setSelected(items.map((m) => m.id))}>{t('gallery.selectAll')}</Button> : null}
          </>
        ) : selected.length ? (
          <>
            <span className="muted small">{t('common.selected', { count: selected.length })}</span>
            <Button small icon="compare" disabled={selected.length < 2 || selected.length > 4} title={t('gallery.compareHint')}
              onClick={() => setCompare(true)}>{t('gallery.compare')}</Button>
            <Button small variant="danger" icon="trash" onClick={() => void removeMany(selected)}>{t('common.delete')}</Button>
            <Button small variant="ghost" onClick={() => setSelected([])}>{t('common.clear')}</Button>
          </>
        ) : local ? (
          <Button small variant="ghost" icon="folder" onClick={() => void mediaCall({ action: 'openFolder' }).catch((e: unknown) => toast(errorText(e), 'error'))}>
            {t('gallery.openFolder')}
          </Button>
        ) : null}
      </header>
      <div className="hint-line muted small">{trash ? t('gallery.trashHint') : t('gallery.dragHint')}</div>

      {list.isLoading ? <div className="center"><span className="spinner big" /></div> : !items.length ? (
        trash ? <Empty icon="trash" title={t('gallery.trashEmpty')} body={t('gallery.trashEmptyHint')} />
          : <Empty icon="gallery" title={t('gallery.empty')} body={t('gallery.emptyHint')} />
      ) : (
        <div className="grid-scroll">
          <div className="grid">
            {items.map((m, i) => (
              <MediaThumb key={m.id} media={m} selected={selected.includes(m.id)} onClick={(e) => click(e, i, m.id)}
                onDoubleClick={trash ? undefined : () => setViewer(m.id)} noDrag={trash} />
            ))}
          </div>
          {list.hasNextPage ? (
            <div className="center"><Button loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t('gallery.loadMore')}</Button></div>
          ) : null}
        </div>
      )}

      {viewer ? <Viewer id={viewer} ids={items.map((m) => m.id)} onClose={() => setViewer(null)} onMove={setViewer}
        onDelete={(id) => void removeMany([id])} /> : null}
      {compare && compareItems.length >= 2 ? <Compare items={compareItems} onClose={() => setCompare(false)} /> : null}
    </div>
  );
}

/** Change clothes: this picture is the person; the clothes come from a recent picture or a file. */
function TryOnBox({ person }: { person: Media }) {
  const { t } = useTranslation();
  const go = useStudio((s) => s.go);
  const upsertJobs = useStudio((s) => s.upsertJobs);
  const models = useQuery({ queryKey: qk.models, queryFn: () => api.models() });
  const installed = (models.data?.items ?? []).filter((x) => x.installed && isTryOnModel(x));
  const model = installed.find((x) => x.registry_defaults.includes('try_on')) ?? installed[0];
  const recent = useQuery({
    queryKey: [...qk.media, 'tryon-picks'], enabled: !!model,
    queryFn: () => api.media({ kind: 'image', role: 'all', limit: 9 }),
  });
  const [clothes, setClothes] = useState<Media | null>(null);
  const [uploading, setUploading] = useState(false);
  const [starting, setStarting] = useState(false);
  const key = useRef(newIdempotencyKey());
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => setClothes(null), [person.id]);
  if (!model) return null;
  const picks = (recent.data?.items ?? []).filter((x) => x.id !== person.id).slice(0, 8);
  if (clothes && !picks.some((x) => x.id === clothes.id)) picks.unshift(clothes);

  async function upload(file: File | undefined) {
    if (!file) return;
    if (!(UPLOAD_TYPES as readonly string[]).includes(file.type) || file.size > MAX_UPLOAD_BYTES) { toast(t('create.unsupportedFile'), 'error'); return; }
    setUploading(true);
    try {
      setClothes(await uploadFile({ name: file.name.slice(-200), type: file.type as (typeof UPLOAD_TYPES)[number], data: new Uint8Array(await file.arrayBuffer()) }));
    } catch (e) {
      toast(errorText(e), 'error');
    } finally {
      setUploading(false);
    }
  }
  async function start() {
    if (!model || !clothes) return;
    setStarting(true);
    try {
      const res = await api.createJob({ task: 'try_on', model_id: model.id, params: {}, input_media_ids: [person.id, clothes.id] }, key.current);
      key.current = newIdempotencyKey();
      upsertJobs([res.job]);
      toast(t('media.tryOnQueued'), 'success');
      go('create', { jobId: res.job.id });
    } catch (e) {
      toast(errorText(e), 'error'); // a network error keeps the key: retrying never queues it twice
    } finally {
      setStarting(false);
    }
  }
  return (
    <form className="stack fix-box" onSubmit={(e) => { e.preventDefault(); void start(); }}>
      <div className="label">{t('media.tryOn')}</div>
      <div className="muted small">{t('media.tryOnBody')}</div>
      <div className="muted small">{t('media.tryOnPick')}</div>
      <div className="pick-grid" role="radiogroup" aria-label={t('media.tryOnPick')}>
        {picks.map((x) => (
          <button key={x.id} type="button" role="radio" aria-checked={clothes?.id === x.id} aria-label={x.prompt ?? x.id}
            className={clothes?.id === x.id ? 'on' : undefined} onClick={() => setClothes(x)}>
            <img src={mediaUrl(x.id, 'thumbnail')} alt="" draggable={false} />
          </button>
        ))}
      </div>
      <input ref={fileInput} type="file" hidden accept={UPLOAD_TYPES.join(',')}
        onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
      <Button icon="upload" loading={uploading} onClick={() => fileInput.current?.click()}>{t('media.tryOnUpload')}</Button>
      <Button type="submit" variant="primary" icon="clothes" loading={starting} disabled={!clothes || uploading}>{t('media.tryOnStart')}</Button>
    </form>
  );
}

function Viewer({ id, ids, onClose, onMove, onDelete }:
{ id: string; ids: string[]; onClose: () => void; onMove: (id: string) => void; onDelete: (id: string) => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const go = useStudio((s) => s.go);
  const tight = useGpuTight();
  const [m, setM] = useState<Media | null>(null);
  const [play, setPlay] = useState(false);
  useEffect(() => { setM(null); setPlay(false); void api.mediaItem(id).then(setM).catch((e: unknown) => { toast(errorText(e), 'error'); onClose(); }); }, [id, onClose]);

  // Fix is a separate pipeline: a model whose only task is image_fix (inspect the picture, then repair it).
  const models = useQuery({ queryKey: qk.models, queryFn: () => api.models() });
  const upsertJobs = useStudio((s) => s.upsertJobs);
  const fixModel = (models.data?.items ?? []).find((x) => x.installed && isFixModel(x));
  // Fixes and extensions repeat an edit of another item, so "Regenerate" (a fresh generation) doesn't apply.
  const isDerived = ['image_fix', 'video_extend', 'try_on', 'extract_clothes', 'image_expand']
    .includes(String((m?.meta as Record<string, unknown> | undefined)?.task ?? ''));
  // Get the clothes: the outfit in this picture, alone on white (ready to use as the clothes in Change clothes).
  const extractModel = (models.data?.items ?? []).find((x) => x.installed && isExtractModel(x));
  const [extracting, setExtracting] = useState(false);
  const extractKey = useRef(newIdempotencyKey());
  async function startExtract() {
    if (!m || !extractModel) return;
    setExtracting(true);
    try {
      const res = await api.createJob({ task: 'extract_clothes', model_id: extractModel.id, params: {}, input_media_ids: [m.id] }, extractKey.current);
      extractKey.current = newIdempotencyKey();
      upsertJobs([res.job]);
      toast(t('media.getClothesQueued'), 'success');
      go('create', { jobId: res.job.id });
    } catch (e) {
      toast(errorText(e), 'error'); // a network error keeps the key: retrying never queues it twice
    } finally {
      setExtracting(false);
    }
  }

  // Expand: new scenery added on the chosen sides; the original part is pasted back unchanged.
  const expandModel = (models.data?.items ?? []).find((x) => x.installed && isExpandModel(x));
  const [expandOpen, setExpandOpen] = useState(false);
  const [expandSides, setExpandSides] = useState<ExpandSides>(EMPTY_EXPANSION);
  const [expandNote, setExpandNote] = useState('');
  const [expanding, setExpanding] = useState(false);
  const expandRequest = useRef<{ fingerprint: string; key: string } | null>(null);
  function closeExpand() {
    if (expanding) return;
    setExpandOpen(false);
    setExpandSides(EMPTY_EXPANSION);
    setExpandNote('');
  }
  async function startExpand() {
    if (!m || !expandModel || expanding || !expandAllowed(m.width, m.height, expandSides)) return;
    const note = expandNote.trim();
    const params = { ...expandSides, ...(note ? { prompt: note } : {}) };
    const fingerprint = JSON.stringify([m.id, expandModel.id, params]);
    if (expandRequest.current?.fingerprint !== fingerprint) expandRequest.current = { fingerprint, key: newIdempotencyKey() };
    setExpanding(true);
    try {
      const res = await api.createJob({
        task: 'image_expand', model_id: expandModel.id, input_media_ids: [m.id], params,
      }, expandRequest.current.key);
      expandRequest.current = null;
      upsertJobs([res.job]);
      setExpandNote('');
      toast(t('media.expandQueued'), 'success');
      go('create', { jobId: res.job.id });
    } catch (e) {
      toast(errorText(e), 'error'); // a network error keeps the key: retrying never queues it twice
    } finally {
      setExpanding(false);
    }
  }

  // Extend: continue a video from its last 0.7 s with a new clip; the longer copy is saved as a new video.
  const extendModels = (models.data?.items ?? []).filter((x) => x.installed && x.tasks.includes('video_extend'));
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
  async function startExtend() {
    if (!m || !extendModel || !extendStops.length) return;
    setExtending(true);
    try {
      const prompt = extendPrompt.trim();
      const res = await api.createJob({
        task: 'video_extend', model_id: extendModel.id, input_media_ids: [m.id],
        params: { frames: extendStops[stopIndex], ...(prompt ? { prompt } : {}) },
      }, extendKey.current);
      extendKey.current = newIdempotencyKey();
      upsertJobs([res.job]);
      setExtendPrompt('');
      toast(t('media.extendQueued'), 'success');
      go('create', { jobId: res.job.id });
    } catch (e) {
      toast(errorText(e), 'error'); // a network error keeps the key: retrying never queues it twice
    } finally {
      setExtending(false);
    }
  }
  const [fixNote, setFixNote] = useState('');
  const [fixing, setFixing] = useState(false);
  const fixKey = useRef(newIdempotencyKey());
  async function startFix() {
    if (!m || !fixModel) return;
    setFixing(true);
    try {
      const note = fixNote.trim();
      const res = await api.createJob({
        task: 'image_fix', model_id: fixModel.id, params: note ? { prompt: note } : {}, input_media_ids: [m.id],
      }, fixKey.current);
      fixKey.current = newIdempotencyKey();
      upsertJobs([res.job]);
      setFixNote('');
      toast(t('media.fixQueued'), 'success');
      go('create', { jobId: res.job.id });
    } catch (e) {
      toast(errorText(e), 'error'); // a network error keeps the key: retrying never queues a second fix
    } finally {
      setFixing(false);
    }
  }

  const idx = ids.indexOf(id);
  const rtl = i18n.dir() === 'rtl';
  async function fav() {
    if (!m) return;
    try { setM(await api.patchMedia(m.id, { favorite: !m.favorite })); void qc.invalidateQueries({ queryKey: qk.media }); }
    catch (e) { toast(errorText(e), 'error'); }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (expandOpen || isTyping(e) || document.querySelector('.modal-backdrop.dialog')) return;
      const prev = rtl ? 'ArrowRight' : 'ArrowLeft';
      const next = rtl ? 'ArrowLeft' : 'ArrowRight';
      if (e.key === prev && idx > 0) onMove(ids[idx - 1]!);
      else if (e.key === next && idx >= 0 && idx < ids.length - 1) onMove(ids[idx + 1]!);
      else if (e.key.toLowerCase() === 'f' && !e.ctrlKey) void fav();
      else if (e.key === 'Delete') onDelete(id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const usedParams = (m?.meta as { params?: Record<string, unknown> } | undefined)?.params;
  const seed = usedParams?.seed !== undefined ? String(usedParams.seed) : null;
  if (expandOpen && m?.kind === 'image' && m.width && m.height && expandModel) {
    const valid = expandAllowed(m.width, m.height, expandSides);
    return <Modal key="expand" onClose={closeExpand} wide label={t('media.expand')}>
      <form className="expand-workspace" onSubmit={(e) => { e.preventDefault(); void startExpand(); }}>
        <ExpandCanvas src={mediaUrl(m.id, 'stream')} width={m.width} height={m.height} sides={expandSides}
          onChange={setExpandSides} disabled={expanding} />
        <aside className="stack expand-controls">
          <div className="row between">
            <h2>{t('media.expand')}</h2>
            <IconButton icon="close" label={t('common.close')} onClick={closeExpand} />
          </div>
          <p className="muted small">{t('media.expandBody')}</p>
          {!valid && hasExpansion(expandSides) ? <p className="warn small" role="status">{t('media.expandTooLong')}</p> : null}
          <div className="field">
            <input value={expandNote} disabled={expanding} maxLength={500} placeholder={t('media.expandNote')}
              aria-label={t('media.expandNote')} onChange={(e) => setExpandNote(e.target.value)} />
          </div>
          <Button type="submit" variant="primary" icon="expand" loading={expanding} disabled={!valid}>{t('media.expandStart')}</Button>
          <Button type="button" disabled={expanding || !hasExpansion(expandSides)}
            onClick={() => setExpandSides(EMPTY_EXPANSION)}>{t('media.expandReset')}</Button>
        </aside>
      </form>
    </Modal>;
  }

  return (
    <Modal onClose={onClose} wide label={m?.prompt ?? 'Media'}>
      <div className="viewer">
        <div className="viewer-stage">
          {idx > 0 ? <IconButton icon={rtl ? 'right' : 'left'} label="Previous" onClick={() => onMove(ids[idx - 1]!)} /> : <span />}
          {!m ? <span className="spinner big" /> : m.kind === 'video' ? (
            tight && !play ? (
              <button type="button" className="poster" onClick={() => setPlay(true)}>
                <img src={mediaUrl(m.id, 'thumbnail')} alt="" /><span className="play-cta">{t('media.play')}</span>
              </button>
            ) : <video key={m.id} src={mediaUrl(m.id, 'stream')} controls autoPlay={!tight || play} loop muted playsInline />
          ) : <img src={mediaUrl(m.id, 'stream')} alt={m.prompt ?? ''} draggable={false} />}
          {idx >= 0 && idx < ids.length - 1 ? <IconButton icon={rtl ? 'left' : 'right'} label="Next" onClick={() => onMove(ids[idx + 1]!)} /> : <span />}
        </div>
        {m ? (
          <aside className="viewer-info">
            <div className="row between">
              <IconButton icon="star" label={m.favorite ? t('media.unfavorite') : t('media.favorite')} active={m.favorite} onClick={() => void fav()} />
              <IconButton icon="close" label={t('common.close')} onClick={onClose} />
            </div>
            {m.prompt ? (
              <div><div className="label">{t('media.prompt')}</div><p className="prompt">{m.prompt}</p></div>
            ) : null}
            <dl>
              {m.model_id ? <><dt>{t('media.model')}</dt><dd>{m.model_id}</dd></> : null}
              {m.width && m.height ? <><dt>{t('media.size')}</dt><dd>{m.width} × {m.height}</dd></> : null}
              {m.duration_s ? <><dt>{t('media.duration')}</dt><dd>{m.duration_s.toFixed(1)} s · {m.fps} fps</dd></> : null}
              {seed ? <><dt>{t('media.seed')}</dt><dd>{seed}</dd></> : null}
              <dt>{t('media.file')}</dt><dd>{formatBytes(m.bytes, i18n.language)}</dd>
              <dt>{t('media.created')}</dt><dd>{new Date(m.created_at).toLocaleString(i18n.language)}</dd>
            </dl>
            <div className="stack">
              <Button icon="download" onClick={() => void mediaCall({ action: 'saveAs', id: m.id })
                .then((ok) => ok && toast(t('media.saved'), 'success')).catch((e: unknown) => toast(errorText(e), 'error'))}>{t('media.saveAs')}</Button>
              {m.kind === 'image' ? (
                <>
                  <Button icon="video" onClick={() => go('create', { mode: 'video', inputId: m.id })}>{t('media.animate')}</Button>
                  <Button icon="wand" onClick={() => go('create', { mode: 'image', inputId: m.id })}>{t('media.reimagine')}</Button>
                </>
              ) : null}
                {m.kind === 'video' && (models.data?.items ?? []).some((x) => x.installed && x.tasks.includes('video_to_video')) ? (
                  <Button icon="video" onClick={() => go('create', { mode: 'video', inputId: m.id })}>{t('create.editVideo')}</Button>
                ) : null}
                {m.kind === 'image' && fixModel ? (
                <form className="stack fix-box" onSubmit={(e) => { e.preventDefault(); void startFix(); }}>
                  <div className="label">{t('media.fix')}</div>
                  <div className="muted small">{t('media.fixBody')}</div>
                  <div className="field">
                    <input value={fixNote} maxLength={500} placeholder={t('media.fixNote')} aria-label={t('media.fixNote')}
                      onChange={(e) => setFixNote(e.target.value)} />
                  </div>
                  <Button type="submit" variant="primary" icon="fix" loading={fixing}>{t('media.fixStart')}</Button>
                </form>
              ) : null}
              {m.kind === 'image' && expandModel && m.width && m.height ? (
                <Button icon="expand" onClick={() => setExpandOpen(true)}>{t('media.expand')}</Button>
              ) : null}
              {m.kind === 'image' && extractModel ? (
                <div className="stack fix-box">
                  <div className="label">{t('media.getClothes')}</div>
                  <div className="muted small">{t('media.getClothesBody')}</div>
                  <Button icon="hanger" loading={extracting} onClick={() => void startExtract()}>{t('media.getClothes')}</Button>
                </div>
              ) : null}
              {m.kind === 'image' ? <TryOnBox person={m} /> : null}
              {m.kind === 'video' && extendModel && extendStops.length > 1 ? (
                <form className="stack fix-box" onSubmit={(e) => { e.preventDefault(); void startExtend(); }}>
                  <div className="label">{t('media.extend')}</div>
                  <div className="muted small">{overlap === 1 ? t('media.extendFromFrame') : t('media.extendBody')}</div>
                  {extendModels.length > 1 ? (
                    <Segmented value={extendModel.id} onChange={setExtendModelId}
                      options={extendModels.map((x) => ({ value: x.id, label: x.name }))} />
                  ) : null}
                  <div className="field">
                    <textarea value={extendPrompt} rows={2} maxLength={4000} placeholder={t('media.extendPrompt')}
                      aria-label={t('media.extendPrompt')} onChange={(e) => setExtendPrompt(e.target.value)} />
                  </div>
                  <Slider label={t('media.extendAdds')} min={0} max={extendStops.length - 1} step={1} value={stopIndex}
                    format={(i) => `+${addedSeconds(i).toFixed(1)} s`} onChange={setExtendStop} />
                  <div className="muted small">{t('media.extendTotal', { seconds: ((m.duration_s ?? 0) + addedSeconds(stopIndex)).toFixed(1) })}</div>
                  <Button type="submit" variant="primary" icon="extend" loading={extending}>{t('media.extendStart')}</Button>
                </form>
              ) : null}
              {m.job_id && !isDerived ? <Button icon="refresh" onClick={() => go('create', { fromJob: m.job_id! })}>{t('media.regenerate')}</Button> : null}
              {m.prompt ? <Button variant="ghost" icon="copy" onClick={() => void navigator.clipboard.writeText(m.prompt!).then(() => toast(t('common.copied')))}>
                {t('media.copyPrompt')}</Button> : null}
              <Button variant="danger" icon="trash" onClick={() => onDelete(m.id)}>{t('media.delete')}</Button>
            </div>
            <div className="muted small">{t('media.keys')}</div>
          </aside>
        ) : null}
      </div>
    </Modal>
  );
}

/** Side-by-side grid for 2–4 items, or an A/B wipe slider for two images. */
export function Compare({ items, onClose }: { items: Media[]; onClose: () => void }) {
  const { t } = useTranslation();
  const canSlide = items.length === 2 && items.every((m) => m.kind === 'image');
  const [mode, setMode] = useState<'grid' | 'slider'>(canSlide ? 'slider' : 'grid');
  const [pos, setPos] = useState(50);
  const tight = useGpuTight();
  const rtl = useTranslation().i18n.dir() === 'rtl';
  return (
    <Modal onClose={onClose} wide label={t('gallery.compare')}>
      <div className="row between">
        <h2>{t('gallery.compare')}</h2>
        <div className="row">
          {canSlide ? <Segmented value={mode} onChange={setMode}
            options={[{ value: 'slider', label: t('gallery.slider') }, { value: 'grid', label: t('gallery.grid') }]} /> : null}
          <IconButton icon="close" label={t('common.close')} onClick={onClose} />
        </div>
      </div>
      {mode === 'slider' && canSlide ? (
        <div className="ab">
          <img src={mediaUrl(items[0]!.id, 'stream')} alt="A" draggable={false} />
          <img src={mediaUrl(items[1]!.id, 'stream')} alt="B" draggable={false} style={{ clipPath: rtl ? `inset(0 ${pos}% 0 0)` : `inset(0 0 0 ${pos}%)` }} />
          <span className="ab-line" style={{ insetInlineStart: `${pos}%` }} />
          <input type="range" min={0} max={100} value={pos} onChange={(e) => setPos(Number(e.target.value))} aria-label={t('gallery.slider')} />
          <span className="ab-tag a">A</span><span className="ab-tag b">B</span>
        </div>
      ) : (
        <div className={`compare-grid n${items.length}`}>
          {items.map((m, i) => (
            <figure key={m.id}>
              {m.kind === 'video'
                ? <video src={mediaUrl(m.id, 'stream')} controls muted loop playsInline autoPlay={!tight} />
                : <img src={mediaUrl(m.id, 'stream')} alt={m.prompt ?? ''} draggable={false} />}
              <figcaption className="small muted">{String.fromCharCode(65 + i)} · {m.model_id ?? ''} {m.width && m.height ? `· ${m.width}×${m.height}` : ''}</figcaption>
            </figure>
          ))}
        </div>
      )}
      <div className="chips">{items.map((m, i) => <Chip key={m.id}>{`${String.fromCharCode(65 + i)}: ${(m.prompt ?? '').slice(0, 60)}`}</Chip>)}</div>
    </Modal>
  );
}
