import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Media, PersonaCreate } from '@las/types';

import { AuthImage } from '@/components/AuthImage';
import { Icon } from '@/components/Icon';
import { Button, Card, Field, IconButton, Row, Section, Segmented, Stepper, Text, Touchable } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { pickImage, uploadPicked } from '@/lib/media';
import { qk } from '@/lib/queryClient';
import { toast } from '@/state/toast';
import { useTheme } from '@/theme';

type Consent = 'self' | 'child';

/** A tick box with its sentence: the consent is the user's own words, so the whole sentence is the target. */
function Tick({ checked, label, onPress }: { checked: boolean; label: string; onPress: () => void }) {
  const { c, radii } = useTheme();
  return (
    <Touchable onPress={onPress} accessibilityRole="checkbox" accessibilityState={{ checked }} accessibilityLabel={label}
      style={{ flexDirection: 'row', gap: 10, padding: 12, borderRadius: radii.md, borderWidth: 1,
        borderColor: checked ? c.accent : c.border, backgroundColor: checked ? c.accentSoft : c.surface }}>
      <Icon name={checked ? 'checkCircle' : 'circle'} size={22} color={checked ? c.accent : c.textTertiary} />
      <Text variant="body" style={{ flex: 1 }}>{label}</Text>
    </Touchable>
  );
}

export default function NewPersona() {
  const { t } = useTranslation();
  const { c, radii } = useTheme();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const [source, setSource] = useState<'made' | 'photos'>('made');
  const [name, setName] = useState('');
  const [age, setAge] = useState(25);
  const [description, setDescription] = useState('');
  const [style, setStyle] = useState('');
  const [voice, setVoice] = useState('');
  const [photos, setPhotos] = useState<Media[]>([]);
  const [consent, setConsent] = useState<Consent | null>(null);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [tried, setTried] = useState(false);

  async function add(from: 'library' | 'camera') {
    const picked = await pickImage(from);
    if (!picked) return;
    setUploading(true);
    try {
      const m = await uploadPicked(picked);
      setPhotos((p) => [...p, m].slice(0, 3));
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setUploading(false);
    }
  }

  const errors = {
    name: !name.trim() ? t('persona.needName') : null,
    look: source === 'made' && !description.trim() ? t('persona.needLook') : null,
    age: source === 'made' && age < 18 ? t('persona.needAdult')
      : consent === 'child' && age >= 18 ? t('persona.needChildAge')
      : consent === 'self' && age < 18 ? t('persona.needSelfAge') : null,
    photos: source === 'photos' && !photos.length ? t('persona.needPhoto') : null,
    consent: source === 'photos' && !consent ? t('persona.needConsent') : null,
  };
  const valid = Object.values(errors).every((e) => !e);

  function pickConsent(v: Consent) {
    setConsent(v);
    if (v === 'child' && age >= 18) setAge(8);
    if (v === 'self' && age < 18) setAge(25);
  }

  async function create() {
    setTried(true);
    if (!valid) { haptics.warning(); return; }
    const body: PersonaCreate = {
      name: name.trim(), age, description: description.trim(), style: style.trim(), voice: voice.trim(), source,
      consent: source === 'photos' ? consent : null, photo_media_ids: source === 'photos' ? photos.map((p) => p.id) : [],
    };
    setSubmitting(true);
    try {
      const p = await api.createPersona(body);
      haptics.success();
      void queryClient.invalidateQueries({ queryKey: qk.personas });
      router.replace({ pathname: '/persona/[id]', params: { id: p.id } });
    } catch (e) {
      haptics.error();
      toast(errorMessage(e), 'error');
    } finally {
      setSubmitting(false);
    }
  }

  const minAge = source === 'made' || consent === 'self' ? 18 : 1;
  const maxAge = consent === 'child' ? 17 : 90;
  return (
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32, gap: 20 }} keyboardShouldPersistTaps="handled">
      <Text variant="body" tone="secondary">{t('persona.intro')}</Text>
      <View style={{ gap: 8 }}>
        <Segmented value={source} onChange={(v) => { setSource(v); if (v === 'made') { setConsent(null); setAge((a) => Math.max(18, a)); } }}
          options={[{ value: 'made', label: t('persona.made'), icon: 'sparkles' }, { value: 'photos', label: t('persona.photos'), icon: 'camera' }]} />
        <Text variant="caption" tone="tertiary">{t(source === 'made' ? 'persona.madeHint' : 'persona.photosHint')}</Text>
      </View>

      <Field label={t('persona.name')} value={name} onChangeText={setName} maxLength={80} error={tried ? errors.name : null} />

      {source === 'photos' ? (
        <Section title={t('persona.photos')}>
          <Row gap={10} style={{ flexWrap: 'wrap' }}>
            {photos.map((m) => (
              <View key={m.id} style={{ width: 92, aspectRatio: 3 / 4, borderRadius: radii.md, overflow: 'hidden', backgroundColor: c.surfaceRaised }}>
                <AuthImage path={m.urls.thumbnail} style={{ width: '100%', height: '100%' }} contentFit="cover" />
                <IconButton icon="close" label={t('create.removeImage')} size={16} onPress={() => setPhotos((p) => p.filter((x) => x.id !== m.id))}
                  style={{ position: 'absolute', top: 4, end: 4, backgroundColor: c.overlay }} />
              </View>
            ))}
            {photos.length < 3 ? (
              <View style={{ width: 92, aspectRatio: 3 / 4, borderRadius: radii.md, borderWidth: 1, borderStyle: 'dashed', borderColor: c.borderStrong,
                alignItems: 'center', justifyContent: 'center', gap: 4 }}>
                {uploading ? <ActivityIndicator color={c.textSecondary} /> : (
                  <Row gap={0}>
                    <IconButton icon="photoAdd" label={t('create.library')} size={22} onPress={() => void add('library')} />
                    <IconButton icon="camera" label={t('create.camera')} size={22} onPress={() => void add('camera')} />
                  </Row>
                )}
              </View>
            ) : null}
          </Row>
          <Text variant="caption" tone={tried && errors.photos ? 'danger' : 'tertiary'}>
            {tried && errors.photos ? errors.photos : t('persona.photosCount', { n: photos.length })}
          </Text>
          <Text variant="label" tone="secondary">{t('persona.consent')}</Text>
          <Tick checked={consent === 'self'} label={t('persona.consentSelf')} onPress={() => pickConsent('self')} />
          <Tick checked={consent === 'child'} label={t('persona.consentChild')} onPress={() => pickConsent('child')} />
          {tried && errors.consent ? <Text variant="caption" tone="danger">{errors.consent}</Text> : null}
        </Section>
      ) : null}

      <Stepper label={t('persona.age')} value={Math.min(maxAge, Math.max(minAge, age))} min={minAge} max={maxAge} step={1}
        onChange={setAge} format={(v) => t('persona.ageValue', { count: v })} error={tried ? errors.age : null} />

      <Field label={t('persona.look')} placeholder={t('persona.lookHint')} value={description} onChangeText={setDescription}
        multiline maxLength={1500} style={{ minHeight: 96, textAlignVertical: 'top' }} error={tried ? errors.look : null} />
      <Field label={t('persona.style')} placeholder={t('persona.styleHint')} value={style} onChangeText={setStyle} maxLength={600} />
      <Field label={t('persona.voice')} placeholder={t('persona.voiceHint')} value={voice} onChangeText={setVoice} maxLength={300} />

      {source === 'photos' && consent ? (
        <Card style={{ padding: 12 }}>
          <Text variant="caption" tone="secondary">{t(consent === 'child' ? 'persona.modeHint.safe' : 'persona.modeHint.open')}</Text>
        </Card>
      ) : null}
      <Button title={t('persona.create')} icon="person" loading={submitting} disabled={uploading} onPress={() => void create()} />
    </ScrollView>
  );
}
