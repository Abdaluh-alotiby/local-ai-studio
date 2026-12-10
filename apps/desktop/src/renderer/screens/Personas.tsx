import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import type { Media, Persona, PersonaCreate, PersonaShot } from '@las/types';

import { mediaUrl } from '../../shared/contract';
import { errorText } from '../i18n';
import { api, confirmDialog, qk, toast, useStudio } from '../lib';
import { Banner, Button, Empty, Field, Icon, IconButton, Section, Segmented, Slider } from '../ui';
import { PhotoPicker, PhotoSlot } from './Films';

const WORKING: readonly Persona['status'][] = ['candidates', 'building'];
const SHOT_WORKING: readonly PersonaShot['status'][] = ['writing', 'drawing', 'filming', 'checking'];
const personaKey = (id: string) => [...qk.personas, id] as const;
const busy = (p: Persona) => WORKING.includes(p.status) || p.shots.some((s) => SHOT_WORKING.includes(s.status));
const cover = (p: Persona) => p.face_media_id ?? p.anchor_media_id ?? p.candidates[0] ?? p.photos[0] ?? null;
const pct = (v: number | null | undefined) => (v == null ? null : Math.round(Math.max(0, v) * 100));
const FRAMING_LABEL = { close: 'persona.framingClose', half: 'persona.framingHalf', full: 'persona.framingFull' } as const;
type Framing = keyof typeof FRAMING_LABEL;
type Consent = 'self' | 'child';

/** A persona picture, or a spinner while it's made. Click to open it in the gallery viewer. */
function Pic({ id, working, ratio = '3 / 4', selected, onClick }: {
  id: string | null; working?: boolean; ratio?: string; selected?: boolean; onClick?: () => void;
}) {
  const go = useStudio((s) => s.go);
  return (
    <button type="button" className={`film-still persona-pic${selected ? ' on' : ''}`} style={{ aspectRatio: ratio }}
      disabled={!id && !onClick} onClick={onClick ?? (() => id && go('gallery', { mediaId: id }))}>
      {id ? <img src={mediaUrl(id, 'thumbnail')} alt="" draggable={false} /> : null}
      {working ? <span className="film-still-busy"><span className="spinner" /></span>
        : !id ? <span className="muted"><Icon name="user" size={22} /></span> : null}
    </button>
  );
}

// ---- the new persona form -----------------------------------------------------------------------
function NewPersona({ onCreated }: { onCreated: (p: Persona) => void }) {
  const { t } = useTranslation();
  const [source, setSource] = useState<'made' | 'photos'>('made');
  const [name, setName] = useState('');
  const [age, setAge] = useState(25);
  const [description, setDescription] = useState('');
  const [style, setStyle] = useState('');
  const [voice, setVoice] = useState('');
  const [photos, setPhotos] = useState<Media[]>([]);
  const [consent, setConsent] = useState<Consent | null>(null);
  const [picking, setPicking] = useState(false);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);

  const errors = {
    name: !name.trim() ? t('persona.needName') : null,
    look: source === 'made' && !description.trim() ? t('persona.needLook') : null,
    age: source === 'made' && age < 7 ? t('persona.needAdult')
      : consent === 'child' && age >= 7 ? t('persona.needChildAge')
      : consent === 'self' && age < 7 ? t('persona.needSelfAge') : null,
    photos: source === 'photos' && !photos.length ? t('persona.needPhoto') : null,
    consent: source === 'photos' && !consent ? t('persona.needConsent') : null,
  };
  const valid = Object.values(errors).every((e) => !e);
  const minAge = source === 'made' || consent === 'self' ? 7 : 1;
  const maxAge = consent === 'child' ? 17 : 90;

  function pickConsent(v: Consent) {
    setConsent(v);
  }
  async function submit() {
    setTried(true);
    if (!valid) return;
    const body: PersonaCreate = {
      name: name.trim(), age, description: description.trim(), style: style.trim(), voice: voice.trim(), source,
      consent: source === 'photos' ? consent : null, photo_media_ids: source === 'photos' ? photos.map((p) => p.id) : [],
    };
    setSaving(true);
    try { onCreated(await api.createPersona(body)); } catch (e) { toast(errorText(e), 'error'); } finally { setSaving(false); }
  }

  return (
    <form className="stack film-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <h2>{t('persona.new')}</h2>
      <p className="muted">{t('persona.intro')}</p>
      <Field hint={t(source === 'made' ? 'persona.madeHint' : 'persona.photosHint')}>
        <Segmented value={source} onChange={(v) => { setSource(v); if (v === 'made') { setConsent(null); setAge((a) => Math.max(7, a)); } }}
          options={[{ value: 'made', label: t('persona.made'), icon: 'sparkles' }, { value: 'photos', label: t('persona.photos'), icon: 'image' }]} />
      </Field>
      <div className="film-settings">
        <Field label={t('persona.name')} error={tried ? errors.name : null}>
          <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Slider label={t('persona.age')} value={18} min={7} max={90} step={1}
          onChange={setAge} format={(v) => String(v)} error={tried ? errors.age : null} />
      </div>

      {source === 'photos' ? (
        <Section title={t('persona.photos')}>
          <div className="row persona-photos">
            {photos.map((m) => (
              <PhotoSlot key={m.id} media={m} icon="user" onChoose={() => undefined} onClear={() => setPhotos((p) => p.filter((x) => x.id !== m.id))} />
            ))}
            {photos.length < 3 ? <PhotoSlot media={null} icon="plus" onChoose={() => setPicking(true)} onClear={() => undefined} /> : null}
          </div>
          <div className={`small ${tried && errors.photos ? 'film-bad' : 'muted'}`}>
            {tried && errors.photos ? errors.photos : t('persona.photosCount', { n: photos.length })}
          </div>
          <div className="label">{t('persona.consent')}</div>
          {(['self', 'child'] as const).map((v) => (
            <label key={v} className={`persona-tick${consent === v ? ' on' : ''}`}>
              <input type="radio" name="consent" checked={consent === v} onChange={() => pickConsent(v)} />
              <span>{t(v === 'self' ? 'persona.consentSelf' : 'persona.consentChild')}</span>
            </label>
          ))}
          {tried && errors.consent ? <div className="small film-bad">{errors.consent}</div> : null}
        </Section>
      ) : null}

      <Field label={t('persona.look')} error={tried ? errors.look : null}>
        <textarea rows={3} maxLength={1500} value={description} placeholder={t('persona.lookHint')} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <div className="film-settings">
        <Field label={t('persona.style')}>
          <input value={style} maxLength={600} placeholder={t('persona.styleHint')} onChange={(e) => setStyle(e.target.value)} />
        </Field>
        <Field label={t('persona.voice')}>
          <input value={voice} maxLength={300} placeholder={t('persona.voiceHint')} onChange={(e) => setVoice(e.target.value)} />
        </Field>
      </div>
      {source === 'photos' && consent ? <Banner>{t(consent === 'child' ? 'persona.modeHint.safe' : 'persona.modeHint.open')}</Banner> : null}
      <div className="row">
        <Button variant="primary" icon="user" type="submit" loading={saving}>{t('persona.create')}</Button>
      </div>
      {picking ? (
        <PhotoPicker onClose={() => setPicking(false)} onPick={(m) => { setPhotos((p) => [...p.filter((x) => x.id !== m.id), m].slice(0, 3)); setPicking(false); }} />
      ) : null}
    </form>
  );
}

// ---- one persona ----------------------------------------------------------------------------------
function checkText(s: PersonaShot, t: TFunction): { text: string; good: boolean } | null {
  const k = s.check;
  if (!k) return null;
  const parts: string[] = [];
  const face = pct(k.face_match);
  if (face != null) parts.push(t('persona.face', { n: face }));
  if (k.body?.ok != null) parts.push(t(k.body.ok ? 'persona.bodyOk' : 'persona.bodyOff'));
  if (s.tries > 1) parts.push(t('persona.tries', { n: s.tries }));
  if (!k.ok) parts.push(t('persona.weak'));
  return { text: parts.join(' · '), good: !!k.ok };
}

function ShotCard({ p, s, onRedo, onRemove }: { p: Persona; s: PersonaShot; onRedo: () => void; onRemove: () => void }) {
  const { t } = useTranslation();
  const working = SHOT_WORKING.includes(s.status);
  const check = s.status === 'done' ? checkText(s, t) : null;
  const what = s.kind === 'clip'
    ? `${t(s.request.motion === 'talk' ? 'persona.talk' : 'persona.move')}${s.request.line ? `: “${s.request.line}”` : ''}`
    : [s.request.outfit, s.request.place, s.request.action].filter(Boolean).join(' · ') || t(FRAMING_LABEL[s.request.framing ?? 'half']);
  const ratio = s.kind === 'clip' ? '9 / 16' : s.request.framing === 'close' ? '1 / 1' : '2 / 3';
  return (
    <div className="card persona-shot">
      <Pic id={s.media_id} working={working} ratio={ratio} />
      <div className="stack">
        <div className="row"><Icon name={s.kind === 'clip' ? 'video' : 'image'} size={15} /><strong className="grow">{what}</strong></div>
        <div className={`small ${s.status === 'failed' || s.status === 'blocked' ? 'film-bad' : working ? 'muted' : 'film-good'}`}>
          {t(`persona.shotStatus.${s.status}`)}{working && s.tries ? ` · ${t('persona.tries', { n: s.tries + 1 })}` : ''}
        </div>
        {check ? <div className={`small ${check.good ? 'film-good' : 'persona-warn'}`}>{check.text}</div> : null}
        {s.check?.note && s.status === 'done' ? <div className="small muted">{s.check.note}</div> : null}
        {s.error ? <div className="small film-bad">{s.error}</div> : null}
        {!working ? (
          <div className="row">
            {p.status === 'ready' ? <Button small icon="refresh" onClick={onRedo}>{t('persona.redo')}</Button> : null}
            <IconButton icon="trash" label={t('persona.remove')} onClick={onRemove} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function MakePictures({ p, act }: { p: Persona; act: (run: () => Promise<Persona>) => Promise<void> }) {
  const { t } = useTranslation();
  const [outfit, setOutfit] = useState('');
  const [outfitPic, setOutfitPic] = useState<Media | null>(null);
  const [place, setPlace] = useState('');
  const [placePic, setPlacePic] = useState<Media | null>(null);
  const [action, setAction] = useState('');
  const [framing, setFraming] = useState<Framing>('half');
  const [count, setCount] = useState(1);
  const [picking, setPicking] = useState<'outfit' | 'place' | null>(null);
  const [sending, setSending] = useState(false);
  async function make() {
    setSending(true);
    await act(() => api.personaPictures(p.id, { outfit: outfit.trim(), outfit_media_id: outfitPic?.id ?? null, place: place.trim(),
      place_media_id: placePic?.id ?? null, action: action.trim(), framing, count }));
    setSending(false);
  }
  return (
    <Section title={t('persona.makePictures')}>
      <div className="persona-make">
        <div className="stack">
          <Field label={t('persona.outfit')}><input value={outfit} maxLength={600} placeholder={t('persona.outfitHint')} onChange={(e) => setOutfit(e.target.value)} /></Field>
          <Field label={t('persona.place')}><input value={place} maxLength={600} placeholder={t('persona.placeHint')} onChange={(e) => setPlace(e.target.value)} /></Field>
          <Field label={t('persona.action')}><input value={action} maxLength={600} placeholder={t('persona.actionHint')} onChange={(e) => setAction(e.target.value)} /></Field>
          <Field label={t('persona.framing')}>
            <Segmented value={framing} onChange={setFraming} options={(Object.keys(FRAMING_LABEL) as Framing[]).map((v) => ({ value: v, label: t(FRAMING_LABEL[v]) }))} />
          </Field>
          <Slider label={t('persona.count')} value={count} min={1} max={4} step={1} onChange={setCount} format={(v) => String(v)} />
        </div>
        <div className="persona-refs">
          <div className="stack"><span className="small muted">{t('persona.outfitPhoto')}</span>
            <PhotoSlot media={outfitPic} icon="clothes" onChoose={() => setPicking('outfit')} onClear={() => setOutfitPic(null)} /></div>
          <div className="stack"><span className="small muted">{t('persona.placePhoto')}</span>
            <PhotoSlot media={placePic} icon="image" onChoose={() => setPicking('place')} onClear={() => setPlacePic(null)} /></div>
        </div>
      </div>
      <div className="row"><Button variant="primary" icon="sparkles" loading={sending} onClick={() => void make()}>{t('persona.make')}</Button></div>
      {picking ? (
        <PhotoPicker onClose={() => setPicking(null)} onPick={(m) => { (picking === 'outfit' ? setOutfitPic : setPlacePic)(m); setPicking(null); }} />
      ) : null}
    </Section>
  );
}

function MakeClip({ p, act }: { p: Persona; act: (run: () => Promise<Persona>) => Promise<void> }) {
  const { t } = useTranslation();
  const pics = [...p.shots.filter((s) => s.kind === 'picture' && s.status === 'done' && s.media_id).map((s) => s.media_id!),
    p.face_media_id, p.body_media_id].filter((m): m is string => !!m);
  const [from, setFrom] = useState<string | null>(null);
  const [motion, setMotion] = useState<'talk' | 'move'>('talk');
  const [line, setLine] = useState('');
  const [action, setAction] = useState('');
  const [sending, setSending] = useState(false);
  const chosen = from && pics.includes(from) ? from : pics[0] ?? null;
  async function make() {
    if (!chosen) return;
    if (motion === 'talk' && !line.trim()) { toast(t('persona.needLine'), 'error'); return; }
    setSending(true);
    await act(() => api.personaClip(p.id, { media_id: chosen, motion, line: line.trim(), action: action.trim() }));
    setSending(false);
  }
  return (
    <Section title={t('persona.makeClip')}>
      <span className="small muted">{t('persona.clipFrom')}</span>
      <div className="persona-strip">
        {pics.map((m) => <Pic key={m} id={m} selected={m === chosen} onClick={() => setFrom(m)} />)}
      </div>
      <div className="film-settings">
        <Field label={t('persona.makeClip')}>
          <Segmented value={motion} onChange={setMotion} options={[{ value: 'talk', label: t('persona.talk') }, { value: 'move', label: t('persona.move') }]} />
        </Field>
        {motion === 'talk' ? (
          <Field label={t('persona.line')}><input value={line} maxLength={300} placeholder={t('persona.lineHint')} onChange={(e) => setLine(e.target.value)} /></Field>
        ) : <div />}
      </div>
      <Field label={t('persona.action')}><input value={action} maxLength={600} placeholder={t('persona.clipActionHint')} onChange={(e) => setAction(e.target.value)} /></Field>
      <div className="row"><Button variant="primary" icon="video" loading={sending} disabled={!chosen} onClick={() => void make()}>{t('persona.make')}</Button></div>
    </Section>
  );
}

function PersonaView({ id, onDeleted }: { id: string; onDeleted: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: personaKey(id), queryFn: () => api.persona(id),
    refetchInterval: (query) => (query.state.data && busy(query.state.data) ? 2500 : false),
  });
  const [acting, setActing] = useState(false);
  const p = q.data;
  if (q.isLoading) return <div className="muted">{t('common.loading')}</div>;
  if (!p) return <Banner tone="danger">{errorText(q.error)}</Banner>;

  async function act(run: () => Promise<Persona>) {
    setActing(true);
    try {
      qc.setQueryData(personaKey(id), await run());
      void qc.invalidateQueries({ queryKey: qk.personas, exact: true });
    } catch (e) {
      toast(errorText(e), 'error');
    } finally {
      setActing(false);
    }
  }
  async function remove() {
    if (!await confirmDialog({ title: t('persona.delete'), body: t('persona.deleteConfirm'), confirm: t('common.delete'), danger: true })) return;
    try {
      await api.deletePersona(id);
      void qc.invalidateQueries({ queryKey: qk.personas });
      onDeleted();
    } catch (e) { toast(errorText(e), 'error'); }
  }
  const faces = [...p.candidates.map((m) => ({ m, k: m })), ...Array.from({ length: p.candidates_pending }, (_, i) => ({ m: null, k: `wait-${i}` }))];

  return (
    <div className="stack film-view">
      <div className="row">
        <h2 className="grow">{p.name}</h2>
        <IconButton icon="trash" label={t('persona.delete')} onClick={() => void remove()} />
      </div>
      <div className="row small">
        <span className={`persona-mode ${p.mode}`}>{t(`persona.mode.${p.mode}`)}</span>
        <span className={p.status === 'failed' ? 'film-bad' : p.status === 'ready' ? 'film-good' : 'muted'}>{t(`persona.status.${p.status}`)}</span>
        {busy(p) ? <span className="spinner" /> : null}
      </div>
      <p className="muted small">{t(`persona.modeHint.${p.mode}`)}</p>
      {p.error ? (
        <Banner tone={p.status === 'failed' ? 'danger' : 'warning'} action={p.status === 'failed' ? <div className="row">
          {p.anchor_media_id ? <Button small icon="refresh" loading={acting} onClick={() => void act(() => api.rebuildPersona(id))}>{t('persona.rebuild')}</Button> : null}
          {p.source === 'made' ? <Button small icon="dice" onClick={() => void act(() => api.morePersonaFaces(id))}>{t('persona.moreFaces')}</Button> : null}
        </div> : undefined}>{p.error}</Banner>
      ) : null}

      {p.status === 'candidates' || p.status === 'choose' ? (
        <Section title={t('persona.status.choose')} actions={p.status === 'choose'
          ? <Button small icon="dice" loading={acting} onClick={() => void act(() => api.morePersonaFaces(id))}>{t('persona.moreFaces')}</Button> : undefined}>
          <p className="muted small">{t('persona.chooseHint')}</p>
          <div className="persona-faces">
            {faces.map(({ m, k }) => (
              <Pic key={k} id={m} ratio="1 / 1" working={!m}
                onClick={m && p.status === 'choose' && !acting ? () => void act(() => api.choosePersonaFace(id, m)) : undefined} />
            ))}
          </div>
        </Section>
      ) : null}

      {p.status === 'building' ? (
        <Section title={t('persona.status.building')}>
          <div className="row persona-building">
            <Pic id={p.anchor_media_id} ratio="1 / 1" working />
            <p className="muted small grow">{t('persona.buildingHint')}</p>
          </div>
        </Section>
      ) : null}

      {p.face_media_id || p.status === 'ready' ? (
        <Section title={t('persona.identity')} actions={p.status === 'ready'
          ? <Button small variant="ghost" icon="refresh" loading={acting} onClick={() => void act(() => api.rebuildPersona(id))}>{t('persona.rebuild')}</Button> : undefined}>
          <div className="persona-identity">
            <figure><Pic id={p.face_media_id} ratio="1 / 1" />
              <figcaption className="small muted">{t('persona.faceSheet')}{p.sheet_match.face != null ? ` · ${t('persona.match', { n: pct(p.sheet_match.face) })}` : ''}</figcaption></figure>
            <figure><Pic id={p.body_media_id} ratio="2 / 3" />
              <figcaption className="small muted">{t('persona.bodySheet')}{p.sheet_match.body != null ? ` · ${t('persona.match', { n: pct(p.sheet_match.body) })}` : ''}</figcaption></figure>
            {p.card ? (
              <div className="card stack persona-card">
                <div className="label">{t('persona.card')}{p.card.age ? ` · ${t('persona.looksAge', { age: p.card.age })}` : ''}</div>
                {p.card.face ? <p className="small"><span className="muted">{t('persona.cardFace')}: </span>{p.card.face}</p> : null}
                {p.card.hair ? <p className="small"><span className="muted">{t('persona.cardHair')}: </span>{p.card.hair}</p> : null}
                {p.card.body ? <p className="small"><span className="muted">{t('persona.cardBody')}: </span>{p.card.body}</p> : null}
              </div>
            ) : null}
          </div>
        </Section>
      ) : null}

      {p.status === 'ready' ? <MakePictures p={p} act={act} /> : null}
      {p.status === 'ready' ? <MakeClip p={p} act={act} /> : null}

      <Section title={t('persona.shots')}>
        {p.shots.length ? (
          <div className="persona-shots">
            {p.shots.map((s) => (
              <ShotCard key={s.id} p={p} s={s} onRedo={() => void act(() => api.redoPersonaShot(id, s.id))}
                onRemove={() => void act(() => api.removePersonaShot(id, s.id))} />
            ))}
          </div>
        ) : <p className="muted small">{t('persona.noShots')}</p>}
      </Section>
    </div>
  );
}

// ---- the screen ---------------------------------------------------------------------------------
export default function Personas() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: qk.personas, queryFn: () => api.personas(),
    refetchInterval: (query) => (query.state.data?.items.some(busy) ? 3000 : false),
  });
  const items = list.data?.items ?? [];
  const [selected, setSelected] = useState<string | 'new' | null>(null);
  const current = selected ?? items[0]?.id ?? 'new';

  return (
    <div className="screen films">
      <aside className="film-list">
        <Button variant="primary" icon="plus" onClick={() => setSelected('new')}>{t('persona.new')}</Button>
        {list.isError ? <Banner tone="danger">{errorText(list.error)}</Banner> : null}
        {items.map((p) => {
          const c = cover(p);
          return (
            <button key={p.id} type="button" className={`film-item${current === p.id ? ' on' : ''}`} onClick={() => setSelected(p.id)}>
              <span className="film-item-cover persona-cover">{c ? <img src={mediaUrl(c, 'thumbnail')} alt="" draggable={false} /> : <Icon name="user" />}</span>
              <span className="stack">
                <strong>{p.name}</strong>
                <span className="small muted">
                  <span className={`persona-mode ${p.mode}`}>{t(`persona.mode.${p.mode}`)}</span> · {t(`persona.status.${p.status}`)}
                </span>
              </span>
              {busy(p) ? <span className="spinner" /> : null}
            </button>
          );
        })}
      </aside>
      <div className="grid-scroll">
        {current === 'new' ? (
          items.length || selected === 'new' ? (
            <NewPersona onCreated={(p) => {
              qc.setQueryData(personaKey(p.id), p);
              void qc.invalidateQueries({ queryKey: qk.personas, exact: true });
              setSelected(p.id);
            }} />
          ) : (
            <Empty icon="user" title={t('persona.empty')} body={t('persona.intro')}
              action={<Button variant="primary" icon="plus" onClick={() => setSelected('new')}>{t('persona.new')}</Button>} />
          )
        ) : <PersonaView key={current} id={current} onDeleted={() => setSelected(null)} />}
      </div>
    </div>
  );
}
