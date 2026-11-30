import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { formatBytes } from '@las/core';
import type { Media } from '@las/types';

import { mediaUrl } from '../../shared/contract';
import { MediaThumb } from '../components';
import { errorText } from '../i18n';
import { api, confirmDialog, isTyping, mediaCall, qk, toast, useGpuTight, useStudio } from '../lib';
import { Button, Chip, Empty, IconButton, Modal, Segmented } from '../ui';

type Filter = 'all' | 'images' | 'videos' | 'favorites' | 'uploads';

function filterQuery(f: Filter, q: string) {
  return {
    kind: f === 'images' ? 'image' as const : f === 'videos' ? 'video' as const : undefined,
    favorite: f === 'favorites' ? true : undefined,
    role: f === 'uploads' ? 'input' as const : 'output' as const,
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (viewer || isTyping(e) || document.querySelector('.modal')) return;
      if ((e.ctrlKey && e.key.toLowerCase() === 'f') || e.key === '/') { e.preventDefault(); searchRef.current?.focus(); }
      if (e.key === 'Escape' && selected.length) setSelected([]);
      if (e.key === 'Delete' && selected.length) void removeMany(selected);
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
    if (e.ctrlKey || e.metaKey || selected.length) {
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
      toast(t('gallery.deleted', { count: r.deleted.length }), 'success');
      setSelected([]);
      setViewer(null);
      void qc.invalidateQueries({ queryKey: qk.media });
    } catch (e) { toast(errorText(e), 'error'); }
  }

  const filters: { value: Filter; label: string }[] = [
    { value: 'all', label: t('gallery.all') }, { value: 'images', label: t('gallery.images') }, { value: 'videos', label: t('gallery.videos') },
    { value: 'favorites', label: t('gallery.favorites') }, { value: 'uploads', label: t('gallery.uploads') },
  ];
  const compareItems = items.filter((m) => selected.includes(m.id));

  return (
    <div className="screen gallery">
      <header className="toolbar">
        <Segmented value={filter} onChange={(f) => { setFilter(f); setSelected([]); }} options={filters} />
        <input ref={searchRef} className="search" type="search" placeholder={t('gallery.search')} value={search}
          onChange={(e) => setSearch(e.target.value)} aria-label={t('gallery.search')} />
        <div className="grow" />
        {selected.length ? (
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
      <div className="hint-line muted small">{t('gallery.dragHint')}</div>

      {list.isLoading ? <div className="center"><span className="spinner big" /></div> : !items.length ? (
        <Empty icon="gallery" title={debounced ? t('gallery.empty') : t('gallery.empty')} body={t('gallery.emptyHint')} />
      ) : (
        <div className="grid-scroll">
          <div className="grid">
            {items.map((m, i) => (
              <MediaThumb key={m.id} media={m} selected={selected.includes(m.id)} onClick={(e) => click(e, i, m.id)}
                onDoubleClick={() => setViewer(m.id)} />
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

function Viewer({ id, ids, onClose, onMove, onDelete }:
{ id: string; ids: string[]; onClose: () => void; onMove: (id: string) => void; onDelete: (id: string) => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const go = useStudio((s) => s.go);
  const tight = useGpuTight();
  const [m, setM] = useState<Media | null>(null);
  const [play, setPlay] = useState(false);
  useEffect(() => { setM(null); setPlay(false); void api.mediaItem(id).then(setM).catch((e: unknown) => { toast(errorText(e), 'error'); onClose(); }); }, [id, onClose]);

  const idx = ids.indexOf(id);
  const rtl = i18n.dir() === 'rtl';
  async function fav() {
    if (!m) return;
    try { setM(await api.patchMedia(m.id, { favorite: !m.favorite })); void qc.invalidateQueries({ queryKey: qk.media }); }
    catch (e) { toast(errorText(e), 'error'); }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || document.querySelector('.modal-backdrop.dialog')) return;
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
              {m.job_id ? <Button icon="refresh" onClick={() => go('create', { fromJob: m.job_id! })}>{t('media.regenerate')}</Button> : null}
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
