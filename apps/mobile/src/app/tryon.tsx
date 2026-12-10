import { useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { newIdempotencyKey } from '@las/api-client';
import { isTryOnModel } from '@las/core';
import type { Media } from '@las/types';

import { AuthImage } from '@/components/AuthImage';
import { Icon } from '@/components/Icon';
import { Button, EmptyState, IconButton, Row, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { pickImage, uploadPicked, type PickedImage } from '@/lib/media';
import { qk } from '@/lib/queryClient';
import { useJobs } from '@/state/jobs';
import { toast } from '@/state/toast';
import { useTryOn, type TryOnSlot } from '@/state/tryon';
import { useTheme } from '@/theme';

/** One picture: what's chosen (or a placeholder), and where to get it from. */
function SlotCard({ slot, media, picked, busy, onPick, onGallery, onClear }: {
  slot: TryOnSlot; media: Media | null; picked: PickedImage | undefined; busy: boolean;
  onPick: (source: 'library' | 'camera') => void; onGallery: () => void; onClear: () => void;
}) {
  const { t } = useTranslation();
  const { c, radii } = useTheme();
  const filled = !!media || !!picked;
  const fill = { width: '100%', height: '100%' } as const;
  return (
    <View style={{ flex: 1, gap: 8 }}>
      <Text variant="overline" tone="tertiary">{t(slot === 'person' ? 'tryon.person' : 'tryon.clothes')}</Text>
      <View style={{ aspectRatio: 3 / 4, borderRadius: radii.md, overflow: 'hidden', backgroundColor: c.surface,
        borderWidth: filled ? 0 : 1, borderColor: c.borderStrong, borderStyle: 'dashed', alignItems: 'center', justifyContent: 'center' }}>
        {media ? <AuthImage path={media.urls.thumbnail} style={fill} contentFit="cover" />
          : picked ? <Image source={{ uri: picked.uri }} style={fill} contentFit="cover" />
          : (
            <View style={{ alignItems: 'center', gap: 8, padding: 12 }}>
              <Icon name={slot === 'person' ? 'person' : 'clothes'} size={30} color={c.textTertiary} />
              <Text variant="caption" tone="secondary" style={{ textAlign: 'center' }}>
                {t(slot === 'person' ? 'tryon.personHint' : 'tryon.clothesHint')}
              </Text>
            </View>
          )}
        {busy ? (
          <View style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: c.overlay }}>
            <ActivityIndicator color="#fff" />
          </View>
        ) : null}
        {filled && !busy ? (
          <IconButton icon="close" label={t('create.removeImage')} size={18} onPress={onClear}
            style={{ position: 'absolute', top: 6, end: 6, backgroundColor: c.overlay }} />
        ) : null}
      </View>
      <Row gap={2} style={{ justifyContent: 'center' }}>
        <IconButton icon="photoAdd" label={t('create.library')} onPress={() => onPick('library')} />
        <IconButton icon="camera" label={t('create.camera')} onPress={() => onPick('camera')} />
        <IconButton icon="gallery" label={t('create.fromGallery')} onPress={onGallery} />
      </Row>
    </View>
  );
}

export default function TryOn() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { person: personParam, clothes: clothesParam } = useLocalSearchParams<{ person?: string; clothes?: string }>();
  const person = useTryOn((s) => s.person);
  const clothes = useTryOn((s) => s.clothes);
  const setSlot = useTryOn((s) => s.set);
  const [local, setLocal] = useState<Partial<Record<TryOnSlot, PickedImage>>>({});
  const [uploading, setUploading] = useState<Partial<Record<TryOnSlot, boolean>>>({});
  const [submitting, setSubmitting] = useState(false);
  const idemKey = useRef(newIdempotencyKey());

  const models = useQuery({ queryKey: qk.models, queryFn: () => api.models() });
  const installed = (models.data?.items ?? []).filter((m) => m.installed && isTryOnModel(m));
  const model = installed.find((m) => m.registry_defaults.includes('try_on')) ?? installed[0];

  // ?person= / ?clothes= (from a photo's page or a gallery pick) fill that slot.
  useEffect(() => {
    const load = (slot: TryOnSlot, id: string | undefined) => {
      if (!id || useTryOn.getState()[slot]?.id === id) return;
      void api.mediaItem(id)
        .then((m) => { setSlot(slot, m); setLocal((l) => ({ ...l, [slot]: undefined })); })
        .catch((e: unknown) => toast(errorMessage(e), 'error'));
    };
    load('person', personParam);
    load('clothes', clothesParam);
  }, [personParam, clothesParam, setSlot]);

  async function choose(slot: TryOnSlot, source: 'library' | 'camera') {
    const picked = await pickImage(source);
    if (!picked) return;
    setLocal((l) => ({ ...l, [slot]: picked }));
    setSlot(slot, null);
    setUploading((u) => ({ ...u, [slot]: true }));
    try {
      setSlot(slot, await uploadPicked(picked));
    } catch (e) {
      setLocal((l) => ({ ...l, [slot]: undefined }));
      toast(errorMessage(e), 'error');
    } finally {
      setUploading((u) => ({ ...u, [slot]: false }));
    }
  }

  const clear = (slot: TryOnSlot) => { setSlot(slot, null); setLocal((l) => ({ ...l, [slot]: undefined })); };

  async function start() {
    if (!model) return;
    if (!person || !clothes) { haptics.warning(); toast(t('tryon.needBoth'), 'error'); return; }
    setSubmitting(true);
    try {
      const res = await api.createJob({
        task: 'try_on', model_id: model.id, params: {}, input_media_ids: [person.id, clothes.id],
      }, idemKey.current);
      idemKey.current = newIdempotencyKey();
      useJobs.getState().upsert([res.job]);
      haptics.success();
      router.push({ pathname: '/job/[id]', params: { id: res.job.id } });
    } catch (e) {
      haptics.error();
      toast(errorMessage(e), 'error'); // a network error keeps the key, so a retry never queues it twice
    } finally {
      setSubmitting(false);
    }
  }

  if (models.isLoading) return <ActivityIndicator style={{ marginTop: 48 }} />;
  if (!model) {
    return (
      <EmptyState icon="clothes" title={t('tryon.noModel')}
        action={<Button title={t('create.openModels')} onPress={() => router.push('/models')} />} />
    );
  }

  const busy = !!uploading.person || !!uploading.clothes;
  return (
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32, gap: 16 }}>
      <Text variant="body" tone="secondary">{t('tryon.body')}</Text>
      <Row gap={12} style={{ alignItems: 'flex-start' }}>
        {(['person', 'clothes'] as const).map((slot) => (
          <SlotCard key={slot} slot={slot} media={slot === 'person' ? person : clothes} picked={local[slot]}
            busy={!!uploading[slot]} onPick={(source) => void choose(slot, source)} onClear={() => clear(slot)}
            onGallery={() => router.push({ pathname: '/gallery', params: { pick: slot } })} />
        ))}
      </Row>
      <Button title={t('tryon.start')} icon="clothes" loading={submitting} disabled={!person || !clothes || busy}
        onPress={() => void start()} />
    </ScrollView>
  );
}
