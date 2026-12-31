import { newIdempotencyKey } from '@las/api-client';
import { DREAMER_MESSAGE_LIMIT, DreamerInputError, DreamerSession, type DreamerIntent, type DreamerMessage } from '@las/core';
import type { DreamerConversationDetail, Media } from '@las/types';
import { useQuery } from '@tanstack/react-query';
import * as Clipboard from 'expo-clipboard';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator, FlatList, Keyboard, KeyboardAvoidingView, Platform, StyleSheet, TextInput, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AuthImage } from '@/components/AuthImage';
import { ConnectionBanner } from '@/components/ConnectionBanner';
import { Icon } from '@/components/Icon';
import { Banner, Button, EmptyState, IconButton, Row, Skeleton, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { pickImage, uploadPicked } from '@/lib/media';
import { useJobs } from '@/state/jobs';
import { useSession } from '@/state/session';
import { toast } from '@/state/toast';
import { useTheme } from '@/theme';

export default function DreamerChatRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return id ? <ChatLoader key={id} id={id} /> : null;
}

function ChatLoader({ id }: { id: string }) {
  const { t } = useTranslation();
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const server = useSession((state) => state.server?.active);
  const chat = useQuery({
    queryKey: ['dreamer', 'conversation', server, api.deviceId, id],
    queryFn: () => api.dreamerConversation(id),
    gcTime: 0,
    staleTime: 'static',
  });

  if (chat.data) return <Chat conversation={chat.data} />;
  return (
    <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: c.bg }}>
      <ChatHeader title={t('dreamer.title')} />
      {chat.isError ? <EmptyState icon="warning" title={t('dreamer.openError')} body={errorMessage(chat.error)}
        action={<Button compact title={t('common.retry')} onPress={() => void chat.refetch()} />} />
        : <View style={{ padding: 16, gap: 18 }}>
          <Skeleton style={{ height: 60, width: '75%', alignSelf: 'flex-end' }} />
          <Skeleton style={{ height: 84, width: '85%' }} />
        </View>}
    </View>
  );
}

function ChatHeader({ title }: { title: string }) {
  const { t } = useTranslation();
  const { c } = useTheme();
  return (
    <Row style={{ minHeight: 54, paddingHorizontal: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.border }}>
      <IconButton icon="chevronBack" label={t('dreamer.back')} onPress={() => {
        Keyboard.dismiss();
        if (router.canGoBack()) router.back();
        else router.replace('/dreamer');
      }} />
      <Text variant="bodyStrong" accessibilityRole="header" numberOfLines={1} style={{ flex: 1 }}>{title}</Text>
      <View style={{ width: 44, alignItems: 'center' }}>
        <Icon size={23} name="dreamer" color={c.accent} />
      </View>
    </Row>
  );
}

function Chat({ conversation }: { conversation: DreamerConversationDetail }) {
  const { t } = useTranslation();
  const { c, radii, type } = useTheme();
  const insets = useSafeAreaInsets();
  const [session] = useState(() => new DreamerSession(api, newIdempotencyKey, conversation.id));
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  const [draft, setDraft] = useState('');
  const [image, setImage] = useState<Media>();
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const thread = useRef<ComponentRef<typeof FlatList<DreamerMessage>>>(null);
  const nearEnd = useRef(true);
  const alive = useRef(true);
  const busy = !!state.pending || uploading;

  useEffect(() => {
    alive.current = true;
    session.restore(conversation.messages, conversation.pending_job_id);
    return () => { alive.current = false; session.reset(); };
  }, [session, conversation.messages, conversation.pending_job_id]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const ios = Platform.OS === 'ios';
    const show = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', () => setKeyboardVisible(true));
    const hide = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setKeyboardVisible(false));
    return () => { show.remove(); hide.remove(); };
  }, []);

  async function attach() {
    setUploadError('');
    setUploading(true);
    try {
      const picked = await pickImage('library');
      if (!picked || !alive.current) return;
      const uploaded = await uploadPicked(picked);
      if (alive.current) setImage(uploaded);
    } catch (error) {
      if (alive.current) setUploadError(errorMessage(error));
    } finally {
      if (alive.current) setUploading(false);
    }
  }

  async function submit(intent: DreamerIntent = 'chat') {
    setUploadError('');
    nearEnd.current = true;
    thread.current?.scrollToEnd({ animated: true });
    if (await session.send(draft, image, intent)) {
      setDraft((current) => current === draft ? '' : current);
      setImage(undefined);
    }
  }

  const firstMessage = state.messages.find((message) => message.role === 'user' && message.text.trim());
  const title = conversation.title || firstMessage?.text.trim() || t('dreamer.title');
  const error = uploadError || (state.error instanceof DreamerInputError ? t(`dreamer.${state.error.key}`)
    : state.error instanceof Error ? state.error.message : state.error ? errorMessage(state.error) : '');
  const canSend = !!draft.trim() || !!image;

  // The full-screen route is keyboard-relative and has no bottom tab bar in its layout.
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'web' ? undefined : 'padding'}
      style={{ flex: 1, paddingTop: insets.top, backgroundColor: c.bg }}>
      <ChatHeader title={title} />
      <ConnectionBanner />
      <FlatList
        ref={thread}
        data={state.messages}
        keyExtractor={(message, index) => message.id ?? String(index)}
        renderItem={({ item }) => <ChatMessage message={item} />}
        contentContainerStyle={{ flexGrow: 1, padding: 16, gap: 20 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        automaticallyAdjustKeyboardInsets={false}
        onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
          nearEnd.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 96;
        }}
        scrollEventThrottle={32}
        onLayout={() => {
          if (nearEnd.current) thread.current?.scrollToEnd({ animated: false });
        }}
        onContentSizeChange={() => {
          if (nearEnd.current) thread.current?.scrollToEnd({ animated: false });
        }}
        ListEmptyComponent={<View style={{ flexGrow: 1, justifyContent: 'center' }}>
          <EmptyState icon="dreamer" title={t('dreamer.startTitle')} body={t('dreamer.start')} />
        </View>}
        ListFooterComponent={state.pending && state.pending !== 'load' ? (
          <Row>
            <ActivityIndicator size="small" color={c.accent} />
            <Text accessibilityLiveRegion="polite" tone="secondary">{t('dreamer.working')}</Text>
          </Row>
        ) : undefined}
      />
      <View style={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: keyboardVisible ? 8 : Math.max(insets.bottom, 12),
        gap: 8, backgroundColor: c.bg, borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.border }}>
        {error ? <Banner tone="danger" title={error} /> : null}
        {state.loaded ? (
          <>
            {image ? <Row>
              <AuthImage path={image.urls.thumbnail ?? image.urls.file} style={{ width: 92, height: 68, borderRadius: radii.sm }}
                accessibilityLabel={t('dreamer.attach')} contentFit="cover" />
              <IconButton icon="close" label={t('common.remove')} disabled={busy} onPress={() => setImage(undefined)} />
            </Row> : null}
            <Row style={{ alignItems: 'flex-end' }}>
              <TextInput
                value={draft}
                onChangeText={setDraft}
                multiline
                maxLength={DREAMER_MESSAGE_LIMIT}
                placeholder={t('dreamer.message')}
                accessibilityLabel={t('dreamer.message')}
                placeholderTextColor={c.textTertiary}
                selectionColor={c.accent}
                returnKeyType="default"
                style={{ ...type.body, color: c.text, backgroundColor: c.surfaceRaised, borderRadius: radii.lg, flex: 1,
                  minHeight: 46, maxHeight: 112, paddingHorizontal: 14, paddingVertical: 11,
                  writingDirection: 'auto', textAlignVertical: 'center' }}
              />
              <IconButton icon="send" label={t('dreamer.send')} size={21} disabled={busy || !canSend}
                tone={canSend ? 'accent' : 'secondary'} onPress={() => void submit()} />
            </Row>
            <Row gap={6} style={{ flexWrap: 'wrap' }}>
              <IconButton icon="photoAdd" label={t('dreamer.attach')} disabled={busy} onPress={() => void attach()} />
              <Button title={t('dreamer.image')} icon="image" compact variant="secondary"
                disabled={busy || !draft.trim()} onPress={() => void submit('image')} />
              <Button title={t('dreamer.video')} icon="video" compact variant="secondary"
                disabled={busy || !draft.trim()} onPress={() => void submit('video')} />
              {uploading ? <ActivityIndicator accessibilityLabel={t('create.uploading')} size="small" color={c.accent} /> : null}
            </Row>
          </>
        ) : (
          <>
            <Text variant="caption" tone="secondary">{t('dreamer.loadHint')}</Text>
            <Row>
              <Button title={t('dreamer.load')} icon="dreamer" compact
                loading={state.pending === 'load'} disabled={busy} onPress={() => void session.load()} />
              <Button title={t('tabs.models')} compact variant="ghost" onPress={() => router.navigate('/models')} />
            </Row>
          </>
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

function ChatMessage({ message }: { message: DreamerMessage }) {
  const { t } = useTranslation();
  const { c, radii } = useTheme();
  const own = message.role === 'user';
  const path = message.image?.urls.thumbnail ?? message.image?.urls.file
    ?? (message.imageId ? `/api/v1/media/${encodeURIComponent(message.imageId)}/thumbnail` : undefined);
  const jobId = message.jobId ?? message.job?.id;
  const [missingAttachment, setMissingAttachment] = useState(false);

  async function copy() {
    try {
      if (!await Clipboard.setStringAsync(message.text)) {
        toast(t('dreamer.copyError'), 'error');
        return;
      }
      toast(t('common.copied'), 'success');
    } catch {
      toast(t('dreamer.copyError'), 'error');
    }
  }

  return (
    <View style={{ alignSelf: own ? 'flex-end' : 'stretch', maxWidth: own ? '88%' : '100%', gap: 4 }}>
      <View style={{ gap: 8, paddingHorizontal: own ? 14 : 0, paddingVertical: own ? 10 : 0,
        backgroundColor: own ? c.surfaceRaised : undefined, borderRadius: radii.lg }}>
        {!own ? <Row gap={6}>
          <Icon name="dreamer" size={16} color={c.accent} />
          <Text variant="label" tone="secondary">{t('dreamer.title')}</Text>
        </Row> : null}
        {path && !missingAttachment ? <AuthImage path={path} accessibilityLabel={t('dreamer.attach')}
          onError={() => setMissingAttachment(true)} contentFit="cover"
          style={{ width: 160, height: 120, maxWidth: '100%', borderRadius: radii.md }} /> : null}
        {missingAttachment ? <Text variant="caption" tone="secondary">{t('dreamer.attachmentUnavailable')}</Text> : null}
        {message.text ? <Text selectable selectionColor={c.accentSoft}>{message.text}</Text> : null}
        {jobId ? <Button title={t('dreamer.openJob')} icon="queue" compact variant="secondary"
          style={{ alignSelf: 'flex-start' }} onPress={() => {
            if (message.job) useJobs.getState().upsert([message.job]);
            router.push({ pathname: '/job/[id]', params: { id: jobId } });
          }} /> : null}
      </View>
      {message.text ? <IconButton icon="copy" label={t('dreamer.copy')} tone="secondary" size={17}
        style={{ alignSelf: own ? 'flex-end' : 'flex-start' }} onPress={() => void copy()} /> : null}
    </View>
  );
}
