import { newIdempotencyKey } from '@las/api-client';
import { DREAMER_MESSAGE_LIMIT, DreamerInputError, DreamerSession, type DreamerIntent } from '@las/core';
import type { Media } from '@las/types';
import { router, useIsFocused } from 'expo-router';
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentRef } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';

import { AuthImage } from '@/components/AuthImage';
import { Icon } from '@/components/Icon';
import { Screen } from '@/components/Screen';
import { Banner, Button, Card, Field, IconButton, Row, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { pickImage, uploadPicked } from '@/lib/media';
import { useJobs } from '@/state/jobs';
import { useTheme } from '@/theme';

export default function DreamerTab() {
  return useIsFocused() ? <Dreamer /> : null;
}

function Dreamer() {
  const { t } = useTranslation();
  const { c, radii } = useTheme();
  const [session] = useState(() => new DreamerSession(api, newIdempotencyKey));
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  const [draft, setDraft] = useState('');
  const [image, setImage] = useState<Media>();
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const thread = useRef<ComponentRef<typeof ScrollView>>(null);
  const screenClosed = useRef(false);
  const busy = !!state.pending || uploading;

  useEffect(() => {
    screenClosed.current = false;
    return () => { screenClosed.current = true; session.reset(); };
  }, [session]);

  async function attach() {
    setUploadError('');
    setUploading(true);
    try {
      const picked = await pickImage('library');
      if (!picked || screenClosed.current) return;
      const uploaded = await uploadPicked(picked);
      if (!screenClosed.current) setImage(uploaded);
    } catch (error) {
      if (!screenClosed.current) setUploadError(errorMessage(error));
    } finally {
      if (!screenClosed.current) setUploading(false);
    }
  }

  async function submit(intent: DreamerIntent = 'chat') {
    setUploadError('');
    if (await session.send(draft, image, intent)) {
      setDraft('');
      setImage(undefined);
    }
  }

  const error = uploadError || (state.error instanceof DreamerInputError ? t(`dreamer.${state.error.key}`)
    : state.error instanceof Error ? state.error.message : state.error ? errorMessage(state.error) : '');
  const previewStyle = { width: 122, height: 90, borderRadius: radii.sm };

  return (
    <Screen title={t('dreamer.title')} right={<Icon name="dreamer" size={29} color={c.accent} />} scroll={false}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView ref={thread} style={{ flex: 1 }} contentContainerStyle={{ gap: 12, padding: 16 }}
          keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
          onContentSizeChange={() => thread.current?.scrollToEnd({ animated: true })}>
          {!state.loaded ? (
            <Card>
              <Text>{t('dreamer.loadHint')}</Text>
              <Button title={t('dreamer.load')} icon="dreamer" loading={state.pending === 'load'} onPress={() => void session.load()} />
              <Button title={t('tabs.models')} compact variant="secondary" onPress={() => router.push('/models')} />
            </Card>
          ) : state.messages.length === 0 ? <Text tone="secondary">{t('dreamer.start')}</Text> : null}
          {state.messages.map((message, i) => (
            <Card key={i} style={{ gap: 6, maxWidth: '90%', alignSelf: message.role === 'user' ? 'flex-end' : 'flex-start',
              backgroundColor: message.role === 'user' ? c.surfaceRaised : c.surface }}>
              <Text variant="label" tone="secondary">{t(message.role === 'user' ? 'dreamer.you' : 'dreamer.title')}</Text>
              {message.image ? <AuthImage path={message.image.urls.thumbnail ?? message.image.urls.file}
                style={previewStyle} accessibilityLabel={t('dreamer.attach')} /> : null}
              {message.text ? <Text>{message.text}</Text> : null}
              {message.job ? <Button title={t('dreamer.openJob')} icon="queue" compact variant="secondary" onPress={() => {
                if (!message.job) return;
                useJobs.getState().upsert([message.job]);
                router.push({ pathname: '/job/[id]', params: { id: message.job.id } });
              }} /> : null}
            </Card>
          ))}
          {state.pending && state.loaded ? <Text accessibilityLiveRegion="polite" tone="secondary">{t('dreamer.working')}</Text> : null}
          {error ? <Banner tone="danger" title={error} /> : null}
        </ScrollView>
        {state.loaded ? (
          <View style={{ padding: 12, gap: 8, borderTopWidth: 1, borderColor: c.border }}>
            {image ? (
              <Row>
                <AuthImage path={image.urls.thumbnail ?? image.urls.file} style={previewStyle} accessibilityLabel={t('dreamer.attach')} />
                <IconButton icon="close" label={t('common.remove')} disabled={busy} onPress={() => setImage(undefined)} />
              </Row>
            ) : null}
            <Field value={draft} onChangeText={setDraft} editable={!busy} multiline maxLength={DREAMER_MESSAGE_LIMIT}
              placeholder={t('dreamer.message')} accessibilityLabel={t('dreamer.message')} style={{ maxHeight: 120 }} />
            <Row gap={4} style={{ flexWrap: 'wrap' }}>
              <IconButton icon="photoAdd" label={t('dreamer.attach')} disabled={busy} onPress={() => void attach()} />
              <Button title={t('dreamer.image')} icon="image" compact variant="secondary"
                disabled={busy || !draft.trim()} onPress={() => void submit('image')} />
              <Button title={t('dreamer.video')} icon="video" compact variant="secondary"
                disabled={busy || !draft.trim()} onPress={() => void submit('video')} />
              <Button title={t('dreamer.send')} compact disabled={busy || (!draft.trim() && !image)} onPress={() => void submit()} />
            </Row>
            {uploading ? <Text variant="caption" tone="secondary">{t('create.uploading')}</Text> : null}
          </View>
        ) : null}
      </KeyboardAvoidingView>
    </Screen>
  );
}
