import { useEffect, useRef, useState, useSyncExternalStore, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { newIdempotencyKey } from '@las/api-client';
import { DREAMER_MESSAGE_LIMIT, DreamerInputError, DreamerSession, type DreamerIntent } from '@las/core';
import type { Media } from '@las/types';

import { MAX_UPLOAD_BYTES, mediaUrl, UPLOAD_TYPES } from '../../shared/contract';
import { errorText } from '../i18n';
import { api, uploadFile, useStudio } from '../lib';
import { Banner, Button, Card, Icon } from '../ui';

export default function Dreamer() {
  const { t } = useTranslation();
  const go = useStudio((s) => s.go);
  const [session] = useState(() => new DreamerSession(api, newIdempotencyKey));
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  const [draft, setDraft] = useState('');
  const [image, setImage] = useState<Media>();
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const sessionClosed = useRef(false);
  const busy = !!state.pending || uploading;

  useEffect(() => {
    sessionClosed.current = false;
    return () => { sessionClosed.current = true; session.reset(); };
  }, [session]);
  useEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [state.messages]);

  async function attach(event: ChangeEvent<HTMLInputElement>) {
    const picked = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!picked || busy) return;
    const type = UPLOAD_TYPES.find((value) => value === picked.type);
    if (!type || picked.size > MAX_UPLOAD_BYTES) {
      setUploadError(t('dreamer.badImage'));
      return;
    }
    setUploadError('');
    setUploading(true);
    try {
      const uploaded = await uploadFile({ name: picked.name.slice(-200), type, data: new Uint8Array(await picked.arrayBuffer()) });
      if (!sessionClosed.current) setImage(uploaded);
    } catch (error) {
      if (!sessionClosed.current) setUploadError(errorText(error));
    } finally {
      if (!sessionClosed.current) setUploading(false);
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
    : state.error instanceof Error ? state.error.message : state.error ? errorText(state.error) : '');

  return (
    <div className="screen">
      <header className="toolbar">
        <span className="dreamer-brand"><Icon name="dreamer" size={25} /></span>
        <h1>{t('dreamer.title')}</h1>
      </header>
      <div className="dreamer-shell">
        <div className="dreamer-thread" ref={thread} role="log" aria-live="polite">
          {!state.loaded ? (
            <Card>
              <p>{t('dreamer.loadHint')}</p>
              <div className="row">
                <Button variant="primary" icon="dreamer" loading={state.pending === 'load'} onClick={() => void session.load()}>{t('dreamer.load')}</Button>
                <Button onClick={() => go('models')}>{t('nav.models')}</Button>
              </div>
            </Card>
          ) : state.messages.length === 0 ? <p className="muted">{t('dreamer.start')}</p> : null}
          {state.messages.map((message, i) => (
            <div key={i} className={`dreamer-message ${message.role}`}>
              <strong className="small">{t(message.role === 'user' ? 'dreamer.you' : 'dreamer.title')}</strong>
              {message.image ? <img src={mediaUrl(message.image.id, 'thumbnail')} alt={t('dreamer.attach')} /> : null}
              {message.text ? <p dir="auto">{message.text}</p> : null}
              {message.job ? <Button small icon="queue" onClick={() => {
                if (!message.job) return;
                useStudio.getState().upsertJobs([message.job]);
                go('create', { jobId: message.job.id });
              }}>{t('dreamer.openJob')}</Button> : null}
            </div>
          ))}
          {state.pending && state.loaded ? <p className="muted" role="status">{t('dreamer.working')}</p> : null}
          {error ? <Banner tone="danger">{error}</Banner> : null}
        </div>
        {state.loaded ? (
          <form className="dreamer-composer" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
            <input ref={file} type="file" accept={UPLOAD_TYPES.join(',')} onChange={(event) => void attach(event)} hidden />
            {image ? (
              <div className="row dreamer-upload">
                <img src={mediaUrl(image.id, 'thumbnail')} alt={t('dreamer.attach')} />
                <Button type="button" small icon="close" disabled={busy} onClick={() => setImage(undefined)}>{t('common.remove')}</Button>
              </div>
            ) : null}
            <textarea value={draft} maxLength={DREAMER_MESSAGE_LIMIT} rows={2} disabled={busy}
              aria-label={t('dreamer.message')} placeholder={t('dreamer.message')} dir="auto"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  if (!busy && (draft.trim() || image)) void submit();
                }
              }} />
            <div className="row">
              <Button type="button" icon="upload" loading={uploading} disabled={busy} onClick={() => file.current?.click()}>{t('dreamer.attach')}</Button>
              <Button type="button" icon="image" disabled={busy || !draft.trim()} onClick={() => void submit('image')}>{t('dreamer.image')}</Button>
              <Button type="button" icon="video" disabled={busy || !draft.trim()} onClick={() => void submit('video')}>{t('dreamer.video')}</Button>
              <Button type="submit" variant="primary" disabled={busy || (!draft.trim() && !image)}>{t('dreamer.send')}</Button>
            </div>
          </form>
        ) : null}
      </div>
    </div>
  );
}
