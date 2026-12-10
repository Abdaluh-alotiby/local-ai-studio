import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { formatDuration } from '@las/core';
import type { Film, FilmCast, FilmCreate, FilmScene, FilmSceneIn, Media } from '@las/types';

import { MAX_UPLOAD_BYTES, UPLOAD_TYPES, mediaUrl } from '../../shared/contract';
import { errorText } from '../i18n';
import { api, confirmDialog, qk, toast, uploadFile, useStudio } from '../lib';
import { Banner, Button, Empty, Field, Icon, IconButton, Modal, Progress, Section, Segmented, Slider, type IconName } from '../ui';

const ACTIVE: readonly Film['status'][] = ['planning', 'framing', 'filming', 'assembling'];
const MAX_CHARACTERS = 4;
const filmKey = (id: string) => [...qk.films, id] as const;
const tone = (f: Film) => (f.status === 'failed' ? 'film-bad' : f.status === 'completed' ? 'film-good' : 'muted');
const cover = (f: Film) => f.final_media_id ?? f.scenes.find((s) => s.frame_media_id)?.frame_media_id
  ?? f.cast.find((c) => c.ref_media_id)?.ref_media_id ?? null;

// ---- picking a photo ----------------------------------------------------------------------------
export function PhotoPicker({ onPick, onClose }: { onPick: (m: Media) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const recent = useQuery({ queryKey: [...qk.media, 'film-picks'], queryFn: () => api.media({ kind: 'image', role: 'all', limit: 24 }) });
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  async function upload(file: File | undefined) {
    if (!file) return;
    if (!(UPLOAD_TYPES as readonly string[]).includes(file.type) || file.size > MAX_UPLOAD_BYTES) { toast(t('create.unsupportedFile'), 'error'); return; }
    setUploading(true);
    try {
      onPick(await uploadFile({ name: file.name.slice(-200), type: file.type as (typeof UPLOAD_TYPES)[number], data: new Uint8Array(await file.arrayBuffer()) }));
    } catch (e) {
      toast(errorText(e), 'error');
    } finally {
      setUploading(false);
    }
  }
  return (
    <Modal onClose={onClose} label={t('film.choosePhoto')}>
      <div className="stack">
        <div className="label">{t('film.choosePhoto')}</div>
        <div className="pick-grid film-picks">
          {(recent.data?.items ?? []).map((m) => (
            <button key={m.id} type="button" aria-label={m.prompt ?? m.id} onClick={() => onPick(m)}>
              <img src={mediaUrl(m.id, 'thumbnail')} alt="" draggable={false} />
            </button>
          ))}
        </div>
        <input ref={fileInput} type="file" hidden accept={UPLOAD_TYPES.join(',')}
          onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
        <div className="row">
          <Button icon="upload" loading={uploading} onClick={() => fileInput.current?.click()}>{t('film.upload')}</Button>
          <div className="grow" />
          <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
        </div>
      </div>
    </Modal>
  );
}

export function PhotoSlot({ media, icon, wide, onChoose, onClear }: { media: Media | null; icon: IconName; wide?: boolean; onChoose: () => void; onClear: () => void }) {
  const { t } = useTranslation();
  return (
    <div className={`film-photo${wide ? ' wide' : ''}`}>
      <button type="button" className="film-photo-pick" onClick={onChoose} aria-label={t('film.choosePhoto')}>
        {media ? <img src={mediaUrl(media.id, 'thumbnail')} alt="" draggable={false} /> : <span className="muted"><Icon name={icon} size={26} /></span>}
      </button>
      {media ? <span className="film-photo-clear"><IconButton icon="close" label={t('film.removePhoto')} onClick={onClear} /></span> : null}
    </div>
  );
}

// ---- the new film form --------------------------------------------------------------------------
interface DraftCharacter { key: number; name: string; description: string; photo: Media | null }
let charKey = 0;
const newCharacter = (): DraftCharacter => ({ key: ++charKey, name: '', description: '', photo: null });

function NewFilm({ onCreated, onCancel }: { onCreated: (f: Film) => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const [idea, setIdea] = useState('');
  const [seconds, setSeconds] = useState(30);
  const [quality, setQuality] = useState<'fast' | 'best'>('fast');
  const [characters, setCharacters] = useState<DraftCharacter[]>(() => [newCharacter()]);
  const [placeText, setPlaceText] = useState('');
  const [placePhoto, setPlacePhoto] = useState<Media | null>(null);
  const [picking, setPicking] = useState<number | 'place' | null>(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);

  const patch = (key: number, p: Partial<DraftCharacter>) => setCharacters((cs) => cs.map((c) => (c.key === key ? { ...c, ...p } : c)));
  const started = (c: DraftCharacter) => !!(c.name.trim() || c.description.trim() || c.photo);
  const castError = (c: DraftCharacter) => !started(c) ? null : !c.name.trim() ? t('film.needName')
    : !c.photo && !c.description.trim() ? t('film.needLook') : null;
  const ideaError = idea.trim().length < 3 ? t('film.needIdea') : null;
  const valid = !ideaError && characters.every((c) => !castError(c));

  async function submit() {
    setTried(true);
    if (!valid) return;
    const body: FilmCreate = {
      idea: idea.trim(), seconds, quality,
      characters: characters.filter(started).map((c) => ({ name: c.name.trim(), description: c.description.trim(), media_ids: c.photo ? [c.photo.id] : [] })),
      place: placeText.trim() || placePhoto ? { description: placeText.trim(), media_ids: placePhoto ? [placePhoto.id] : [] } : null,
    };
    setBusy(true);
    try {
      onCreated(await api.createFilm(body));
    } catch (e) {
      toast(errorText(e), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack film-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <h2>{t('film.new')}</h2>
      <p className="muted">{t('film.intro')}</p>
      <Field label={t('film.idea')} error={tried ? ideaError : null}>
        <textarea rows={4} maxLength={3000} value={idea} placeholder={t('film.ideaHint')} onChange={(e) => setIdea(e.target.value)} />
      </Field>
      <div className="film-settings">
        <Slider label={t('film.length')} value={seconds} min={10} max={120} step={5} onChange={setSeconds}
          format={(v) => t('film.seconds', { count: v })} />
        <Field label={t('film.quality')} hint={t(quality === 'fast' ? 'film.fastHint' : 'film.bestHint')}>
          <Segmented value={quality} onChange={setQuality} options={[{ value: 'fast', label: t('film.fast') }, { value: 'best', label: t('film.best') }]} />
        </Field>
      </div>

      <Section title={t('film.characters')}>
        <p className="muted small">{t('film.charactersHint')}</p>
        <div className="film-cast-form">
          {characters.map((c, i) => (
            <div key={c.key} className="card film-character">
              <PhotoSlot media={c.photo} icon="user" onChoose={() => setPicking(c.key)} onClear={() => patch(c.key, { photo: null })} />
              <div className="stack grow">
                <div className="row">
                  <input className="grow" value={c.name} maxLength={40} placeholder={t('film.name', { n: i + 1 })}
                    aria-label={t('film.name', { n: i + 1 })} onChange={(e) => patch(c.key, { name: e.target.value })} />
                  {characters.length > 1 ? (
                    <IconButton icon="trash" label={t('film.removeCharacter')} onClick={() => setCharacters((cs) => cs.filter((x) => x.key !== c.key))} />
                  ) : null}
                </div>
                <Field error={tried ? castError(c) : null}>
                  <textarea rows={3} maxLength={600} value={c.description} placeholder={t('film.lookHint')}
                    aria-label={t('film.lookHint')} onChange={(e) => patch(c.key, { description: e.target.value })} />
                </Field>
              </div>
            </div>
          ))}
        </div>
        {characters.length < MAX_CHARACTERS ? (
          <div><Button variant="ghost" icon="plus" onClick={() => setCharacters((cs) => [...cs, newCharacter()])}>{t('film.addCharacter')}</Button></div>
        ) : null}
      </Section>

      <Section title={t('film.place')}>
        <p className="muted small">{t('film.placeHint')}</p>
        <div className="card film-character">
          <PhotoSlot wide media={placePhoto} icon="image" onChoose={() => setPicking('place')} onClear={() => setPlacePhoto(null)} />
          <textarea className="grow" rows={4} maxLength={600} value={placeText} placeholder={t('film.placeDescribe')}
            aria-label={t('film.placeDescribe')} onChange={(e) => setPlaceText(e.target.value)} />
        </div>
      </Section>

      <div className="row">
        <Button type="submit" variant="primary" icon="sparkles" loading={busy}>{t('film.write')}</Button>
        <Button variant="ghost" onClick={onCancel}>{t('common.cancel')}</Button>
        <span className="muted small">{t('film.writeHint')}</span>
      </div>

      {picking !== null ? (
        <PhotoPicker onClose={() => setPicking(null)} onPick={(m) => {
          if (picking === 'place') setPlacePhoto(m); else patch(picking, { photo: m });
          setPicking(null);
        }} />
      ) : null}
    </form>
  );
}

// ---- a film -------------------------------------------------------------------------------------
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

function Still({ id, state, play, onOpen }: { id: string | null; state: StepState; play?: boolean; onOpen: (id: string) => void }) {
  const busy = state === 'queued' || state === 'working';
  return (
    <button type="button" className="film-still" disabled={!id} onClick={() => id && onOpen(id)}>
      {id ? <img src={mediaUrl(id, 'thumbnail')} alt="" draggable={false} /> : null}
      {busy ? <span className="film-still-busy"><span className="spinner" /></span>
        : state === 'failed' ? <span className="film-still-badge danger"><Icon name="alert" size={22} /></span>
        : play && id ? <span className="film-still-badge"><Icon name="play" size={22} filled /></span>
        : !id ? <span className="muted"><Icon name="image" size={22} /></span> : null}
    </button>
  );
}

function Cast({ cast, onOpen }: { cast: FilmCast[]; onOpen: (id: string) => void }) {
  const { t } = useTranslation();
  if (!cast.length) return null;
  return (
    <Section title={t('film.cast')}>
      <div className="film-cast">
        {cast.map((m) => (
          <figure key={m.id} className={m.role === 'place' ? 'wide' : undefined}>
            <Still id={m.ref_media_id} state={m.ref_media_id ? 'done' : m.state} onOpen={onOpen} />
            <figcaption>{m.role === 'place' ? t('film.place') : m.name}</figcaption>
          </figure>
        ))}
      </div>
    </Section>
  );
}

const toEditable = (s: FilmScene): FilmSceneIn => ({
  id: s.id, seconds: s.seconds, summary: s.summary, characters: s.characters, first_frame: s.first_frame, motion: s.motion,
});

function FilmView({ id, onDeleted }: { id: string; onDeleted: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const go = useStudio((s) => s.go);
  const q = useQuery({
    queryKey: filmKey(id), queryFn: () => api.film(id),
    refetchInterval: (query) => (query.state.data && ACTIVE.includes(query.state.data.status) ? 2500 : false),
  });
  const [edits, setEdits] = useState<{ board: string; scenes: FilmSceneIn[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const film = q.data;
  if (q.isLoading) return <div className="muted">{t('common.loading')}</div>;
  if (!film) return <Banner tone="danger">{errorText(q.error)}</Banner>;

  const open = (mid: string) => go('gallery', { mediaId: mid });
  const active = ACTIVE.includes(film.status);
  const board = film.status === 'review' ? film.scenes.map((s) => s.id).join() : '';
  const scenes = edits && edits.board === board ? edits.scenes : film.scenes.map(toEditable);
  const setScenes = (next: FilmSceneIn[]) => setEdits({ board, scenes: next });
  const edit = (i: number, p: Partial<FilmSceneIn>) => setScenes(scenes.map((s, j) => (j === i ? { ...s, ...p } : s)));
  const edited = !!edits && edits.board === board;
  const incomplete = scenes.some((s) => !s.first_frame.trim() || !s.motion.trim());
  let start = 0;

  async function act(run: () => Promise<Film>) {
    setBusy(true);
    try {
      qc.setQueryData(filmKey(id), await run());
      void qc.invalidateQueries({ queryKey: qk.films, exact: true });
    } catch (e) {
      toast(errorText(e), 'error');
    } finally {
      setBusy(false);
    }
  }
  async function redo(scene: FilmScene, part: 'frame' | 'video') {
    if (film!.status === 'completed' && !await confirmDialog({ title: t('film.redoConfirm'), body: t('film.redoConfirmBody'), confirm: t('film.redo') })) return;
    void act(() => api.redoScene(id, scene.id, part));
  }
  async function remove() {
    if (!await confirmDialog({ title: t('film.deleteConfirm'), body: t('film.deleteHint'), confirm: t('common.delete'), danger: true })) return;
    try {
      await api.deleteFilm(id);
      void qc.invalidateQueries({ queryKey: qk.films });
      onDeleted();
    } catch (e) { toast(errorText(e), 'error'); }
  }

  return (
    <div className="stack film-view">
      <div className="row">
        <h2 className="grow">{film.title || t('film.untitled')}</h2>
        <IconButton icon="trash" label={t('common.delete')} onClick={() => void remove()} />
      </div>
      <div className={`small ${tone(film)}`}>
        {t(`film.status.${film.status}`)}{film.total_s ? ` · ${formatDuration(film.total_s)}` : ''}
      </div>
      <p className="muted">{t(`film.hint.${film.status}`)}</p>
      {active ? <Progress value={film.progress.total ? film.progress.done / film.progress.total : null} /> : null}

      {film.status === 'failed' ? (
        <Banner tone="danger" action={<div className="row">
          <Button small icon="refresh" loading={busy} onClick={() => void act(() => api.retryFilm(id))}>{t('common.retry')}</Button>
          {film.scenes.length === 0 ? <Button small onClick={() => void act(() => api.rewriteStoryboard(id))}>{t('film.rewrite')}</Button> : null}
        </div>}>{film.error ?? t('film.failed')}</Banner>
      ) : null}

      {film.final_media_id ? (
        <div className="film-final">
          <Still id={film.final_media_id} state="done" play onOpen={open} />
          <Button variant="primary" icon="play" onClick={() => open(film.final_media_id!)}>{t('film.watch')}</Button>
        </div>
      ) : null}

      <Cast cast={film.cast} onOpen={open} />

      {film.status === 'review' ? (
        <Section title={t('film.storyboard')}>
          {film.style ? <div className="muted small">{t('film.style')}: {film.style}</div> : null}
          {film.plan_notes?.length ? (
            <div className="muted small">{t('film.planNotes')}: {film.plan_notes.join(' · ')}</div>
          ) : null}
          {scenes.map((s, i) => {
            const from = start;
            start += s.seconds;
            return (
              <div key={s.id ?? i} className="card">
                <div className="row">
                  <strong className="grow">{t('film.scene', { n: i + 1 })} · {formatDuration(from)}–{formatDuration(from + s.seconds)}</strong>
                  <label className="row small muted">{t('film.sceneLength')}
                    <input type="number" min={2} max={10} value={s.seconds} className="film-seconds"
                      onChange={(e) => edit(i, { seconds: Math.max(2, Math.min(10, Number(e.target.value) || 2)) })} />
                  </label>
                  {scenes.length > 1 ? <IconButton icon="trash" label={t('film.removeScene')} onClick={() => setScenes(scenes.filter((_, j) => j !== i))} /> : null}
                </div>
                {film.scenes.find((x) => x.id === s.id)?.shot ? (
                  <div className="muted small">{film.scenes.find((x) => x.id === s.id)?.shot}</div>
                ) : null}
                <Field label={t('film.summary')}><textarea rows={2} maxLength={500} value={s.summary ?? ''} onChange={(e) => edit(i, { summary: e.target.value })} /></Field>
                <div className="film-two">
                  <Field label={t('film.firstFrame')}><textarea rows={4} maxLength={1500} value={s.first_frame} onChange={(e) => edit(i, { first_frame: e.target.value })} /></Field>
                  <Field label={t('film.motion')}><textarea rows={4} maxLength={1500} value={s.motion} onChange={(e) => edit(i, { motion: e.target.value })} /></Field>
                </div>
              </div>
            );
          })}
          <div className="row">
            <span className="muted small grow">{t('film.total', { time: formatDuration(start) })}</span>
            <Button disabled={busy} icon="refresh" onClick={() => void act(() => api.rewriteStoryboard(id))}>{t('film.rewrite')}</Button>
            <Button variant="primary" icon="image" loading={busy} disabled={incomplete} onClick={() => void act(async () => {
              if (edited) await api.editFilm(id, { scenes });
              return api.makeFilmFrames(id);
            })}>{t('film.makeFrames')}</Button>
          </div>
        </Section>
      ) : film.scenes.length ? (
        <Section title={t('film.scenes')}>
          <div className="film-scenes">
            {film.scenes.map((s, i) => {
              const showClip = !!s.clip_media_id || s.clip_state !== 'waiting';
              const failed = s.frame_state === 'failed' || s.clip_state === 'failed';
              return (
                <div key={s.id} className="card">
                  <strong>{t('film.scene', { n: i + 1 })} · {formatDuration(s.start_s)}–{formatDuration(s.end_s)}</strong>
                  {s.summary ? <div className="muted small">{s.summary}</div> : null}
                  {s.shot ? <div className="muted small">{s.shot}</div> : null}
                  {s.frame_from === 'previous' ? <div className="muted small">{t('film.shotFrom', { n: i })}</div> : null}
                  <Still id={showClip ? s.clip_media_id ?? s.frame_media_id : s.frame_media_id}
                    state={showClip ? s.clip_state : s.frame_state} play={!!s.clip_media_id} onOpen={open} />
                  <div className={`small ${failed ? 'film-bad' : 'muted'}`}>
                    {showClip ? t(`film.clipState.${s.clip_state}`) : t(`film.frameState.${s.frame_state}`)}
                  </div>
                  {(() => {
                    const c = checkLine(s, t);
                    return c ? <div className={`small ${c.bad ? 'film-bad' : 'muted'}`}>{c.text}</div> : null;
                  })()}
                  {film.status === 'frames' || film.status === 'completed' ? (
                    <div className="row">
                      <Button small icon="refresh" disabled={busy} onClick={() => void redo(s, 'frame')}>{t('film.redoFrame')}</Button>
                      {film.status === 'completed' ? <Button small icon="refresh" disabled={busy} onClick={() => void redo(s, 'video')}>{t('film.redoVideo')}</Button> : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </Section>
      ) : active ? <div className="muted"><span className="spinner" /> {t('film.writing')}</div> : null}

      <div className="row">
        {film.status === 'frames' ? (
          <Button variant="primary" icon="video" loading={busy} onClick={() => void act(() => api.makeFilmVideos(id))}>{t('film.makeVideos')}</Button>
        ) : null}
        {active ? <Button variant="ghost" icon="stop" disabled={busy} onClick={() => void act(() => api.cancelFilm(id))}>{t('film.cancel')}</Button> : null}
      </div>
    </div>
  );
}

// ---- the screen ---------------------------------------------------------------------------------
export default function Films() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: qk.films, queryFn: () => api.films(),
    refetchInterval: (query) => (query.state.data?.items.some((f) => ACTIVE.includes(f.status)) ? 3000 : false),
  });
  const items = list.data?.items ?? [];
  const [selected, setSelected] = useState<string | 'new' | null>(null);
  const current = selected ?? items[0]?.id ?? 'new';

  return (
    <div className="screen films">
      <aside className="film-list">
        <Button variant="primary" icon="plus" onClick={() => setSelected('new')}>{t('film.new')}</Button>
        {list.isError ? <Banner tone="danger">{errorText(list.error)}</Banner> : null}
        {items.map((f) => {
          const c = cover(f);
          return (
            <button key={f.id} type="button" className={`film-item${current === f.id ? ' on' : ''}`} onClick={() => setSelected(f.id)}>
              <span className="film-item-cover">{c ? <img src={mediaUrl(c, 'thumbnail')} alt="" draggable={false} /> : <Icon name="video" />}</span>
              <span className="stack">
                <strong>{f.title || t('film.untitled')}</strong>
                <span className={`small ${tone(f)}`}>
                  {t(`film.status.${f.status}`)} · {t('film.sceneCount', { count: f.scenes.length || f.scene_count })}
                </span>
                {ACTIVE.includes(f.status) ? <Progress value={f.progress.total ? f.progress.done / f.progress.total : null} /> : null}
              </span>
            </button>
          );
        })}
      </aside>
      <div className="grid-scroll">
        {current === 'new' ? (
          items.length || selected === 'new' ? (
            <NewFilm onCancel={() => setSelected(null)} onCreated={(f) => {
              qc.setQueryData(filmKey(f.id), f);
              void qc.invalidateQueries({ queryKey: qk.films, exact: true });
              setSelected(f.id);
            }} />
          ) : (
            <Empty icon="video" title={t('film.empty')} body={t('film.intro')}
              action={<Button variant="primary" icon="plus" onClick={() => setSelected('new')}>{t('film.new')}</Button>} />
          )
        ) : <FilmView key={current} id={current} onDeleted={() => setSelected(null)} />}
      </div>
    </div>
  );
}
