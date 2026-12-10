import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQueryClient } from '@tanstack/react-query';
import type { FilmCreate, Media } from '@las/types';

import { AuthImage } from '@/components/AuthImage';
import { Icon, type IconName } from '@/components/Icon';
import { Button, Card, Field, IconButton, Row, Section, Segmented, Slider, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { pickImage, uploadPicked, type PickedImage } from '@/lib/media';
import { qk } from '@/lib/queryClient';
import { MAX_CHARACTERS, useFilmDraft } from '@/state/film';
import { toast } from '@/state/toast';
import { useTheme } from '@/theme';

/** Film lengths offered, in seconds. The director splits it into scenes of about 5 s. */
const LENGTHS = [10, 15, 20, 30, 45, 60, 90, 120];

/** A photo slot: what's chosen (or a placeholder), and where to get it from. */
function Photo({ media, picked, busy, icon, wide, onPick, onGallery, onClear }: {
  media: Media | null; picked: PickedImage | undefined; busy: boolean; icon: IconName; wide?: boolean;
  onPick: (source: 'library' | 'camera') => void; onGallery: () => void; onClear: () => void;
}) {
  const { t } = useTranslation();
  const { c, radii } = useTheme();
  const filled = !!media || !!picked;
  const fill = { width: '100%', height: '100%' } as const;
  return (
    <View style={{ width: wide ? '100%' : 96, gap: 4 }}>
      <View style={{ aspectRatio: wide ? 16 / 9 : 3 / 4, borderRadius: radii.md, overflow: 'hidden', backgroundColor: c.surfaceRaised,
        borderWidth: filled ? 0 : 1, borderColor: c.borderStrong, borderStyle: 'dashed', alignItems: 'center', justifyContent: 'center' }}>
        {media ? <AuthImage path={media.urls.thumbnail} style={fill} contentFit="cover" />
          : picked ? <Image source={{ uri: picked.uri }} style={fill} contentFit="cover" />
          : <Icon name={icon} size={26} color={c.textTertiary} />}
        {busy ? (
          <View style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: c.overlay }}>
            <ActivityIndicator color="#fff" />
          </View>
        ) : null}
        {filled && !busy ? (
          <IconButton icon="close" label={t('create.removeImage')} size={16} onPress={onClear}
            style={{ position: 'absolute', top: 4, end: 4, backgroundColor: c.overlay }} />
        ) : null}
      </View>
      <Row gap={0} style={{ justifyContent: 'center' }}>
        <IconButton icon="photoAdd" label={t('create.library')} size={20} onPress={() => onPick('library')} />
        <IconButton icon="camera" label={t('create.camera')} size={20} onPress={() => onPick('camera')} />
        <IconButton icon="gallery" label={t('create.fromGallery')} size={20} onPress={onGallery} />
      </Row>
    </View>
  );
}

export default function NewFilm() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const d = useFilmDraft();
  const [local, setLocal] = useState<Record<string, PickedImage | undefined>>({});
  const [uploading, setUploading] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState(false);
  const [tried, setTried] = useState(false);

  async function choose(slot: string, source: 'library' | 'camera') {
    const picked = await pickImage(source);
    if (!picked) return;
    setLocal((l) => ({ ...l, [slot]: picked }));
    d.setPhoto(slot, null);
    setUploading((u) => ({ ...u, [slot]: true }));
    try {
      useFilmDraft.getState().setPhoto(slot, await uploadPicked(picked));
    } catch (e) {
      setLocal((l) => ({ ...l, [slot]: undefined }));
      toast(errorMessage(e), 'error');
    } finally {
      setUploading((u) => ({ ...u, [slot]: false }));
    }
  }
  const clear = (slot: string) => { d.setPhoto(slot, null); setLocal((l) => ({ ...l, [slot]: undefined })); };
  const gallery = (slot: string) => router.push({ pathname: '/gallery', params: { pick: `film:${slot}` } });
  const photoProps = (slot: string, media: Media | null) => ({
    media, picked: local[slot], busy: !!uploading[slot],
    onPick: (source: 'library' | 'camera') => void choose(slot, source), onGallery: () => gallery(slot), onClear: () => clear(slot),
  });

  // A character card left completely empty is ignored; a started one needs a name and a photo or description.
  const cast = d.characters.filter((c) => c.name.trim() || c.description.trim() || c.photo);
  const castError = (c: (typeof d.characters)[number]) => {
    if (!(c.name.trim() || c.description.trim() || c.photo)) return null;
    if (!c.name.trim()) return t('film.needName');
    if (!c.photo && !c.description.trim()) return t('film.needLook');
    return null;
  };
  const ideaError = d.idea.trim().length < 3 ? t('film.needIdea') : null;
  const busy = Object.values(uploading).some(Boolean);
  const valid = !ideaError && d.characters.every((c) => !castError(c));

  async function start() {
    setTried(true);
    if (!valid) { haptics.warning(); return; }
    const place = d.placeDescription.trim() || d.placePhoto
      ? { description: d.placeDescription.trim(), media_ids: d.placePhoto ? [d.placePhoto.id] : [] } : null;
    const body: FilmCreate = {
      idea: d.idea.trim(), seconds: d.seconds, quality: d.quality, place,
      characters: cast.map((c) => ({ name: c.name.trim(), description: c.description.trim(), media_ids: c.photo ? [c.photo.id] : [] })),
    };
    setSubmitting(true);
    try {
      const film = await api.createFilm(body);
      haptics.success();
      d.reset();
      setLocal({});
      void queryClient.invalidateQueries({ queryKey: qk.films });
      router.replace({ pathname: '/film/[id]', params: { id: film.id } });
    } catch (e) {
      haptics.error();
      toast(errorMessage(e), 'error');
    } finally {
      setSubmitting(false);
    }
  }

  const lengthIndex = Math.max(0, LENGTHS.indexOf(d.seconds));
  return (
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32, gap: 20 }} keyboardShouldPersistTaps="handled">
      <Text variant="body" tone="secondary">{t('film.intro')}</Text>

      <Field label={t('film.idea')} placeholder={t('film.ideaHint')} value={d.idea} onChangeText={(idea) => d.set({ idea })}
        multiline maxLength={3000} style={{ minHeight: 110, textAlignVertical: 'top' }} error={tried ? ideaError : null} />

      <Slider label={t('film.length')} count={LENGTHS.length} index={lengthIndex}
        onChange={(i) => d.set({ seconds: LENGTHS[i] ?? 30 })} format={(i) => t('film.seconds', { count: LENGTHS[i] ?? 30 })} />

      <View style={{ gap: 8 }}>
        <Text variant="label" tone="secondary">{t('film.quality')}</Text>
        <Segmented value={d.quality} onChange={(quality) => d.set({ quality })}
          options={[{ value: 'fast', label: t('film.fast') }, { value: 'best', label: t('film.best') }]} />
        <Text variant="caption" tone="tertiary">{t(d.quality === 'fast' ? 'film.fastHint' : 'film.bestHint')}</Text>
      </View>

      <Section title={t('film.characters')}>
        <Text variant="caption" tone="secondary">{t('film.charactersHint')}</Text>
        {d.characters.map((c, i) => {
          const err = tried ? castError(c) : null;
          return (
            <Card key={c.key} style={{ padding: 12 }}>
              <Row gap={12} style={{ alignItems: 'flex-start' }}>
                <Photo icon="person" {...photoProps(c.key, c.photo)} />
                <View style={{ flex: 1, gap: 8 }}>
                  <Row gap={4}>
                    <View style={{ flex: 1 }}>
                      <Field placeholder={t('film.name', { n: i + 1 })} value={c.name} maxLength={40}
                        onChangeText={(name) => d.setCharacter(c.key, { name })} />
                    </View>
                    {d.characters.length > 1 ? (
                      <IconButton icon="trash" label={t('film.removeCharacter')} size={18} tone="danger"
                        onPress={() => { d.removeCharacter(c.key); clear(c.key); }} />
                    ) : null}
                  </Row>
                  <Field placeholder={t('film.lookHint')} value={c.description} multiline maxLength={600}
                    style={{ minHeight: 72, textAlignVertical: 'top' }} onChangeText={(description) => d.setCharacter(c.key, { description })}
                    error={err} />
                </View>
              </Row>
            </Card>
          );
        })}
        {d.characters.length < MAX_CHARACTERS ? (
          <Button variant="ghost" icon="plus" title={t('film.addCharacter')} onPress={d.addCharacter} />
        ) : null}
      </Section>

      <Section title={t('film.place')}>
        <Text variant="caption" tone="secondary">{t('film.placeHint')}</Text>
        <Photo icon="place" wide {...photoProps('place', d.placePhoto)} />
        <Field placeholder={t('film.placeDescribe')} value={d.placeDescription} multiline maxLength={600}
          style={{ minHeight: 72, textAlignVertical: 'top' }} onChangeText={(placeDescription) => d.set({ placeDescription })} />
      </Section>

      <Button title={t('film.write')} icon="sparkles" loading={submitting} disabled={busy} onPress={() => void start()} />
      <Text variant="caption" tone="tertiary" style={{ textAlign: 'center' }}>{t('film.writeHint')}</Text>
    </ScrollView>
  );
}
