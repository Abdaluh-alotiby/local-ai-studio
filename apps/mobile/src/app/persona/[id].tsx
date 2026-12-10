import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Media, Persona, PersonaShot } from '@las/types';

import { AuthImage } from '@/components/AuthImage';
import { Icon } from '@/components/Icon';
import { Banner, Button, Card, Field, IconButton, Row, Section, Segmented, Stepper, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { pickImage, uploadPicked } from '@/lib/media';
import { qk } from '@/lib/queryClient';
import { percent, personaBusy, personaPictures, SHOT_WORKING } from '@/state/persona';
import { toast } from '@/state/toast';
import { useTheme } from '@/theme';

const thumb = (id: string) => `/api/v1/media/${id}/thumbnail`;
const openMedia = (id: string) => router.push({ pathname: '/media/[id]', params: { id } });
type Framing = 'close' | 'half' | 'full';

/** A picture of the persona (or a spinner while it's made); tap to open it full size. */
function Pic({ id, ratio = 3 / 4, busy, selected, onPress, width }: {
  id: string | null; ratio?: number; busy?: boolean; selected?: boolean; onPress?: () => void; width?: number | `${number}%`;
}) {
  const { c, radii } = useTheme();
  return (
    <Pressable disabled={!id && !onPress} onPress={onPress ?? (() => id && openMedia(id))} style={({ pressed }) => ({ width, opacity: pressed ? 0.85 : 1 })}>
      <View style={{ aspectRatio: ratio, borderRadius: radii.md, overflow: 'hidden', backgroundColor: c.surfaceRaised,
        alignItems: 'center', justifyContent: 'center', borderWidth: selected ? 2 : 0, borderColor: c.accent }}>
        {id ? <AuthImage path={thumb(id)} cacheKey={`${id}-thumb`} style={{ width: '100%', height: '100%' }} contentFit="cover" />
          : busy ? <ActivityIndicator color={c.textSecondary} /> : <Icon name="person" size={22} color={c.textTertiary} />}
        {id && busy ? (
          <View style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: c.overlay }}>
            <ActivityIndicator color="#fff" />
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

/** An optional reference picture (outfit or place): pick, upload, clear. */
function RefPicture({ media, onChange, label }: { media: Media | null; onChange: (m: Media | null) => void; label: string }) {
  const { t } = useTranslation();
  const { c, radii } = useTheme();
  const [busy, setBusy] = useState(false);
  async function pick() {
    const picked = await pickImage('library');
    if (!picked) return;
    setBusy(true);
    try { onChange(await uploadPicked(picked)); } catch (e) { toast(errorMessage(e), 'error'); } finally { setBusy(false); }
  }
  return (
    <Row gap={10}>
      <View style={{ width: 56, height: 56, borderRadius: radii.sm, overflow: 'hidden', backgroundColor: c.surfaceRaised,
        alignItems: 'center', justifyContent: 'center' }}>
        {busy ? <ActivityIndicator color={c.textSecondary} />
          : media ? <AuthImage path={media.urls.thumbnail} style={{ width: '100%', height: '100%' }} contentFit="cover" />
          : <Icon name="photoAdd" size={20} color={c.textTertiary} />}
      </View>
      <Button compact variant="secondary" icon="photoAdd" title={label} onPress={() => void pick()} style={{ flex: 1 }} />
      {media ? <IconButton icon="close" label={t('create.removeImage')} size={18} onPress={() => onChange(null)} /> : null}
    </Row>
  );
}

function checkText(s: PersonaShot, t: TFunction): { text: string; tone: 'success' | 'warning' | 'tertiary' } | null {
  const k = s.check;
  if (!k) return null;
  const parts: string[] = [];
  const face = percent(k.face_match);
  if (face != null) parts.push(t('persona.face', { n: face }));
  if (k.body?.ok != null) parts.push(t(k.body.ok ? 'persona.bodyOk' : 'persona.bodyOff'));
  if (s.tries > 1) parts.push(t('persona.tries', { n: s.tries }));
  if (!k.ok) parts.push(t('persona.weak'));
  return { text: parts.join(' · '), tone: k.ok ? 'success' : 'warning' };
}

const FRAMING_LABEL = { close: 'persona.framingClose', half: 'persona.framingHalf', full: 'persona.framingFull' } as const;

function ShotCard({ p, s, onRedo, onRemove }: { p: Persona; s: PersonaShot; onRedo: () => void; onRemove: () => void }) {
  const { t } = useTranslation();
  const { c } = useTheme();
  const working = SHOT_WORKING.includes(s.status);
  const check = s.status === 'done' ? checkText(s, t) : null;
  const what = s.kind === 'clip'
    ? `${t(s.request.motion === 'talk' ? 'persona.talk' : 'persona.move')}${s.request.line ? `: “${s.request.line}”` : ''}`
    : [s.request.outfit, s.request.place, s.request.action].filter(Boolean).join(' · ') || t(FRAMING_LABEL[s.request.framing ?? 'half']);
  return (
    <Card style={{ padding: 10 }}>
      <Row gap={12} style={{ alignItems: 'flex-start' }}>
        <Pic id={s.media_id} busy={working} width={84} ratio={s.kind === 'clip' ? 9 / 16 : s.request.framing === 'close' ? 1 : 2 / 3} />
        <View style={{ flex: 1, gap: 4 }}>
          <Row gap={6}>
            <Icon name={s.kind === 'clip' ? 'video' : 'image'} size={14} color={c.textSecondary} />
            <Text variant="label" numberOfLines={2} style={{ flex: 1 }}>{what}</Text>
          </Row>
          <Text variant="caption" tone={s.status === 'failed' || s.status === 'blocked' ? 'danger' : working ? 'secondary' : 'success'}>
            {t(`persona.shotStatus.${s.status}`)}{working && s.tries ? ` · ${t('persona.tries', { n: s.tries + 1 })}` : ''}
          </Text>
          {check ? <Text variant="caption" tone={check.tone}>{check.text}</Text> : null}
          {s.check?.note && s.status === 'done' ? <Text variant="caption" tone="tertiary" numberOfLines={2}>{s.check.note}</Text> : null}
          {s.error ? <Text variant="caption" tone="danger" numberOfLines={3}>{s.error}</Text> : null}
          {!working ? (
            <Row gap={0} style={{ marginStart: -8 }}>
              {p.status === 'ready' ? <IconButton icon="retry" label={t('persona.redo')} size={18} onPress={onRedo} /> : null}
              <IconButton icon="trash" label={t('persona.remove')} size={18} tone="danger" onPress={onRemove} />
            </Row>
          ) : null}
        </View>
      </Row>
    </Card>
  );
}

function MakePictures({ p }: { p: Persona }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [outfit, setOutfit] = useState('');
  const [outfitPic, setOutfitPic] = useState<Media | null>(null);
  const [place, setPlace] = useState('');
  const [placePic, setPlacePic] = useState<Media | null>(null);
  const [action, setAction] = useState('');
  const [framing, setFraming] = useState<Framing>('half');
  const [count, setCount] = useState(1);
  const [busy, setBusy] = useState(false);
  async function make() {
    setBusy(true);
    try {
      const out = await api.personaPictures(p.id, { outfit: outfit.trim(), outfit_media_id: outfitPic?.id ?? null, place: place.trim(),
        place_media_id: placePic?.id ?? null, action: action.trim(), framing, count });
      queryClient.setQueryData(qk.persona(p.id), out);
      haptics.success();
    } catch (e) {
      haptics.error();
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section title={t('persona.makePictures')}>
      <Field label={t('persona.outfit')} placeholder={t('persona.outfitHint')} value={outfit} onChangeText={setOutfit} maxLength={600} />
      <RefPicture media={outfitPic} onChange={setOutfitPic} label={t('persona.outfitPhoto')} />
      <Field label={t('persona.place')} placeholder={t('persona.placeHint')} value={place} onChangeText={setPlace} maxLength={600} />
      <RefPicture media={placePic} onChange={setPlacePic} label={t('persona.placePhoto')} />
      <Field label={t('persona.action')} placeholder={t('persona.actionHint')} value={action} onChangeText={setAction} maxLength={600} />
      <Text variant="label" tone="secondary">{t('persona.framing')}</Text>
      <Segmented value={framing} onChange={setFraming} options={[
        { value: 'close', label: t('persona.framingClose') }, { value: 'half', label: t('persona.framingHalf') },
        { value: 'full', label: t('persona.framingFull') }]} />
      <Stepper label={t('persona.count')} value={count} min={1} max={4} step={1} onChange={setCount} />
      <Button title={t('persona.make')} icon="sparkles" loading={busy} onPress={() => void make()} />
    </Section>
  );
}

function MakeClip({ p }: { p: Persona }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const pics = personaPictures(p);
  const [from, setFrom] = useState<string | null>(null);
  const [motion, setMotion] = useState<'talk' | 'move'>('talk');
  const [line, setLine] = useState('');
  const [action, setAction] = useState('');
  const [busy, setBusy] = useState(false);
  const chosen = from && pics.includes(from) ? from : pics[0] ?? null;
  async function make() {
    if (!chosen) { toast(t('persona.needPicture'), 'error'); return; }
    if (motion === 'talk' && !line.trim()) { haptics.warning(); toast(t('persona.needLine'), 'error'); return; }
    setBusy(true);
    try {
      const out = await api.personaClip(p.id, { media_id: chosen, motion, line: line.trim(), action: action.trim() });
      queryClient.setQueryData(qk.persona(p.id), out);
      haptics.success();
    } catch (e) {
      haptics.error();
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section title={t('persona.makeClip')}>
      <Text variant="caption" tone="secondary">{t('persona.clipFrom')}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
        {pics.map((m) => <Pic key={m} id={m} width={64} selected={m === chosen} onPress={() => setFrom(m)} />)}
      </ScrollView>
      <Segmented value={motion} onChange={setMotion} options={[
        { value: 'talk', label: t('persona.talk') }, { value: 'move', label: t('persona.move') }]} />
      {motion === 'talk' ? (
        <Field label={t('persona.line')} placeholder={t('persona.lineHint')} value={line} onChangeText={setLine} maxLength={300} />
      ) : null}
      <Field label={t('persona.action')} placeholder={t('persona.clipActionHint')} value={action} onChangeText={setAction} maxLength={600} />
      <Button title={t('persona.make')} icon="animate" loading={busy} disabled={!chosen} onPress={() => void make()} />
    </Section>
  );
}

export default function PersonaScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTranslation();
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const [acting, setActing] = useState(false);
  const q = useQuery({
    queryKey: qk.persona(id), queryFn: () => api.persona(id),
    refetchInterval: (query) => (query.state.data && personaBusy(query.state.data) ? 3000 : false),
  });
  const p = q.data;

  async function act(fn: () => Promise<Persona>) {
    setActing(true);
    try {
      queryClient.setQueryData(qk.persona(id), await fn());
      void queryClient.invalidateQueries({ queryKey: qk.personas, exact: true });
    } catch (e) {
      haptics.error();
      toast(errorMessage(e), 'error');
    } finally {
      setActing(false);
    }
  }
  function remove() {
    Alert.alert(t('persona.delete'), t('persona.deleteConfirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('persona.delete'), style: 'destructive', onPress: () => void (async () => {
        try {
          await api.deletePersona(id);
          void queryClient.invalidateQueries({ queryKey: qk.personas });
          router.back();
        } catch (e) { toast(errorMessage(e), 'error'); }
      })() },
    ]);
  }

  if (!p) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        {q.isError ? <Text tone="danger">{errorMessage(q.error)}</Text> : <ActivityIndicator color={c.textSecondary} />}
      </View>
    );
  }
  const faces = [...p.candidates, ...Array.from({ length: p.candidates_pending }, () => null)];
  return (
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32, gap: 24 }} keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={q.isRefetching && !personaBusy(p)} onRefresh={() => void q.refetch()} />}>
      <Stack.Screen options={{ title: p.name }} />
      <Card style={{ padding: 12, gap: 4 }}>
        <Row gap={8}>
          <Icon name={p.mode === 'safe' ? 'checkCircle' : 'person'} size={18} color={p.mode === 'safe' ? c.signal : c.textSecondary} />
          <Text variant="bodyStrong">{t(`persona.mode.${p.mode}`)}</Text>
          <Text variant="caption" tone="tertiary">· {t(`persona.status.${p.status}`)}</Text>
        </Row>
        <Text variant="caption" tone="secondary">{t(`persona.modeHint.${p.mode}`)}</Text>
      </Card>
      {p.error ? <Banner tone={p.status === 'failed' ? 'danger' : 'warning'} icon="warning" title={p.error} /> : null}

      {p.status === 'candidates' || p.status === 'choose' ? (
        <Section title={t('persona.status.choose')}>
          <Text variant="caption" tone="secondary">{t('persona.chooseHint')}</Text>
          <Row gap={10} style={{ flexWrap: 'wrap' }}>
            {faces.map((m, i) => (
              <Pic key={m ?? `pending-${i}`} id={m} ratio={1} width="48%" busy={!m}
                onPress={m && p.status === 'choose' && !acting ? () => void act(() => api.choosePersonaFace(p.id, m)) : undefined} />
            ))}
          </Row>
          {p.status === 'choose' ? (
            <Button variant="secondary" icon="dice" title={t('persona.moreFaces')} loading={acting} onPress={() => void act(() => api.morePersonaFaces(p.id))} />
          ) : null}
        </Section>
      ) : null}

      {p.status === 'building' ? (
        <Section title={t('persona.status.building')}>
          <Row gap={12} style={{ alignItems: 'flex-start' }}>
            <Pic id={p.anchor_media_id} width={96} ratio={1} busy />
            <Text variant="caption" tone="secondary" style={{ flex: 1 }}>{t('persona.buildingHint')}</Text>
          </Row>
        </Section>
      ) : null}

      {p.face_media_id || p.status === 'ready' ? (
        <Section title={t('persona.identity')}>
          <Row gap={10}>
            <View style={{ flex: 1, gap: 4 }}>
              <Pic id={p.face_media_id} ratio={1} />
              <Text variant="caption" tone="tertiary">
                {t('persona.faceSheet')}{p.sheet_match.face != null ? ` · ${t('persona.match', { n: percent(p.sheet_match.face) })}` : ''}
              </Text>
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <Pic id={p.body_media_id} ratio={2 / 3} />
              <Text variant="caption" tone="tertiary">
                {t('persona.bodySheet')}{p.sheet_match.body != null ? ` · ${t('persona.match', { n: percent(p.sheet_match.body) })}` : ''}
              </Text>
            </View>
          </Row>
          {p.card ? (
            <Card style={{ padding: 12, gap: 6 }}>
              <Text variant="label" tone="secondary">{t('persona.card')}{p.card.age ? ` · ${t('persona.looksAge', { age: p.card.age })}` : ''}</Text>
              {p.card.face ? <Text variant="caption"><Text variant="caption" tone="secondary">{t('persona.cardFace')}: </Text>{p.card.face}</Text> : null}
              {p.card.hair ? <Text variant="caption"><Text variant="caption" tone="secondary">{t('persona.cardHair')}: </Text>{p.card.hair}</Text> : null}
              {p.card.body ? <Text variant="caption"><Text variant="caption" tone="secondary">{t('persona.cardBody')}: </Text>{p.card.body}</Text> : null}
            </Card>
          ) : null}
        </Section>
      ) : null}

      {p.status === 'failed' || p.status === 'ready' ? (
        <Row gap={8}>
          {p.anchor_media_id ? (
            <Button variant="ghost" icon="retry" title={t('persona.rebuild')} loading={acting} style={{ flex: 1 }}
              onPress={() => void act(() => api.rebuildPersona(p.id))} />
          ) : null}
          {p.source === 'made' && p.status === 'failed' ? (
            <Button variant="ghost" icon="dice" title={t('persona.moreFaces')} style={{ flex: 1 }}
              onPress={() => void act(() => api.morePersonaFaces(p.id))} />
          ) : null}
        </Row>
      ) : null}

      {p.status === 'ready' ? <MakePictures p={p} /> : null}
      {p.status === 'ready' ? <MakeClip p={p} /> : null}

      {p.shots.length ? (
        <Section title={t('persona.shots')}>
          {p.shots.map((s) => (
            <ShotCard key={s.id} p={p} s={s} onRedo={() => void act(() => api.redoPersonaShot(p.id, s.id))}
              onRemove={() => void act(() => api.removePersonaShot(p.id, s.id))} />
          ))}
        </Section>
      ) : p.status === 'ready' ? <Text variant="caption" tone="tertiary">{t('persona.noShots')}</Text> : null}

      <Button variant="danger" icon="trash" title={t('persona.delete')} onPress={remove} />
    </ScrollView>
  );
}
