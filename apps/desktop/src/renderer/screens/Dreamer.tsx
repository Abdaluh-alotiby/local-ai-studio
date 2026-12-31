import { useEffect, useRef, useState, useSyncExternalStore, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { newIdempotencyKey } from '@las/api-client';
import { DREAMER_MESSAGE_LIMIT, DreamerInputError, DreamerSession, type DreamerIntent, type DreamerMessage } from '@las/core';
import type { DreamerConversation, DreamerConversationDetail, Media } from '@las/types';

import { MAX_UPLOAD_BYTES, mediaUrl, UPLOAD_TYPES } from '../../shared/contract';
import { errorText } from '../i18n';
import { api, toast, uploadFile, useStudio } from '../lib';
import { Banner, Button, Empty, Icon, IconButton } from '../ui';

export default function Dreamer() {
  const connection = useStudio((s) => s.conn);
  return <DreamerWorkspace key={JSON.stringify([connection?.baseUrl, connection?.deviceId])} />;
}

function DreamerWorkspace() {
  const { t, i18n } = useTranslation();
  const [conversations, setConversations] = useState<DreamerConversation[]>();
  const [selected, setSelected] = useState<string>();
  const [listError, setListError] = useState('');
  const [createError, setCreateError] = useState('');
  const [creating, setCreating] = useState(false);
  const [revision, setRevision] = useState(0);
  const dateFormat = new Intl.DateTimeFormat(i18n.resolvedLanguage, { dateStyle: 'medium' });

  useEffect(() => {
    let active = true;
    void api.dreamerConversations().then(({ items }) => {
      if (active) {
        setConversations(items);
        setListError('');
      }
    }).catch((error: unknown) => { if (active) setListError(errorText(error)); });
    return () => { active = false; };
  }, [revision]);

  async function create() {
    setCreating(true);
    setCreateError('');
    try {
      const chat = await api.createDreamerConversation();
      setConversations((items) => [chat, ...(items ?? []).filter((item) => item.id !== chat.id)]);
      setSelected(chat.id);
      setRevision((value) => value + 1);
    } catch (error) {
      setCreateError(errorText(error));
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="screen dreamer-screen">
      <header className="toolbar">
        <span className="dreamer-brand"><Icon name="dreamer" size={24} /></span>
        <h1>{t('dreamer.title')}</h1>
      </header>
      <div className="dreamer-layout">
        <nav className="dreamer-history" aria-label={t('dreamer.conversations')}>
          <div className="dreamer-history-header">
            <h2>{t('dreamer.conversations')}</h2>
            <Button icon="plus" variant="primary" loading={creating} onClick={() => void create()}>{t('dreamer.newChat')}</Button>
          </div>
          <div className="dreamer-history-list">
            {createError ? <Banner tone="danger">{createError}</Banner> : null}
            {listError ? (
              <Banner tone="danger" action={<Button small onClick={() => {
                setListError('');
                setRevision((value) => value + 1);
              }}>{t('common.retry')}</Button>}>{listError}</Banner>
            ) : conversations === undefined ? (
              <p role="status" className="row muted small"><span className="spinner" aria-hidden="true" />{t('dreamer.loadingChats')}</p>
            ) : conversations.length === 0 ? <p className="muted small">{t('dreamer.noChats')}</p> : null}
            {conversations?.length ? (
              <ul>
                {conversations.map((chat) => (
                  <li key={chat.id}>
                    <button className="dreamer-chat-link" type="button" aria-current={chat.id === selected ? 'true' : undefined}
                      onClick={() => setSelected(chat.id)}>
                      <strong className="truncate" dir="auto">{chat.title || t('dreamer.newChat')}</strong>
                      <time dateTime={chat.updated_at}>{dateFormat.format(new Date(chat.updated_at))}</time>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </nav>
        {selected ? (
          <DreamerConversationView key={selected} id={selected} title={conversations?.find((chat) => chat.id === selected)?.title}
            onChanged={() => setRevision((value) => value + 1)} />
        ) : (
          <div className="dreamer-welcome">
            <Empty icon="dreamer" title={t(conversations?.length ? 'dreamer.selectChat' : 'dreamer.startChat')} />
          </div>
        )}
      </div>
    </div>
  );
}

function DreamerConversationView({ id, title, onChanged }: { id: string; title?: string | null; onChanged: () => void }) {
  const { t } = useTranslation();
  const [detail, setDetail] = useState<DreamerConversationDetail>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    void api.dreamerConversation(id).then((chat) => { if (active) setDetail(chat); })
      .catch((cause: unknown) => { if (active) setError(errorText(cause)); });
    return () => { active = false; };
  }, [id, revision]);

  if (detail) return <DreamerThread detail={detail} title={title} onChanged={onChanged} />;
  return (
    <div className="dreamer-welcome">
      {error ? (
        <Banner tone="danger" action={<Button small onClick={() => {
          setError('');
          setRevision((value) => value + 1);
        }}>{t('common.retry')}</Button>}>{error}</Banner>
      ) : (
        <p role="status" className="row muted"><span className="spinner" aria-hidden="true" />{t('dreamer.loadingChat')}</p>
      )}
    </div>
  );
}

function DreamerThread({ detail, title, onChanged }: {
  detail: DreamerConversationDetail;
  title?: string | null;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const go = useStudio((s) => s.go);
  const [session] = useState(() => new DreamerSession(api, newIdempotencyKey, detail.id));
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  const [draft, setDraft] = useState('');
  const [image, setImage] = useState<Media>();
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [openingJob, setOpeningJob] = useState<string>();
  const file = useRef<HTMLInputElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const followThread = useRef(true);
  const sessionClosed = useRef(false);
  const busy = !!state.pending || uploading;

  useEffect(() => {
    sessionClosed.current = false;
    session.restore(detail.messages, detail.pending_job_id);
    return () => { sessionClosed.current = true; session.reset(); };
  }, [session, detail]);
  useEffect(() => {
    if (followThread.current && thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [state.messages, state.pending]);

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
    followThread.current = true;
    const sent = await session.send(draft, image, intent);
    if (sessionClosed.current) return;
    onChanged();
    if (sent) {
      setDraft('');
      setImage(undefined);
    }
  }

  async function copyMessage(message: string) {
    try {
      await navigator.clipboard.writeText(message);
      toast(t('common.copied'), 'success');
    } catch (error) {
      toast(errorText(error), 'error');
    }
  }

  async function openGeneration(message: DreamerMessage) {
    const id = message.jobId ?? message.job?.id;
    if (!id || openingJob) return;
    setOpeningJob(id);
    try {
      const job = message.job ?? await api.job(id);
      if (!sessionClosed.current) {
        useStudio.getState().upsertJobs([job]);
        go('create', { jobId: id });
      }
    } catch (error) {
      if (!sessionClosed.current) toast(errorText(error), 'error');
    } finally {
      if (!sessionClosed.current) setOpeningJob(undefined);
    }
  }

  const error = uploadError || (state.error instanceof DreamerInputError ? t(`dreamer.${state.error.key}`)
    : state.error ? errorText(state.error) : '');

  return (
    <section className="dreamer-shell" aria-label={t('dreamer.conversation')}>
      <header className="dreamer-thread-header">
        <h2 className="truncate" dir="auto">{title || detail.title || t('dreamer.newChat')}</h2>
      </header>
      <div className="dreamer-scroll" ref={thread} onScroll={(event) => {
        const el = event.currentTarget;
        followThread.current = el.scrollHeight - el.clientHeight - el.scrollTop < 80;
      }}>
        <div className="dreamer-thread" role="log" aria-live="polite">
          {state.messages.length === 0 ? <Empty icon="dreamer" title={t('dreamer.emptyThread')} body={t('dreamer.start')} /> : null}
          {state.messages.map((message, i) => (
            <div key={message.id ?? i} className={`dreamer-message ${message.role}`}>
              <header>
                <strong className="small">{t(message.role === 'user' ? 'dreamer.you' : 'dreamer.title')}</strong>
                {message.text ? <IconButton icon="copy" label={t('dreamer.copyMessage')} onClick={() => void copyMessage(message.text)} /> : null}
              </header>
              {message.imageId ? <img src={mediaUrl(message.imageId, 'thumbnail')} alt={t('dreamer.attach')} /> : null}
              {message.text ? <p dir="auto">{message.text}</p> : null}
              {message.jobId || message.job ? (
                <Button small icon="queue" loading={openingJob === (message.jobId ?? message.job?.id)}
                  disabled={!!openingJob} onClick={() => void openGeneration(message)}>{t('dreamer.openJob')}</Button>
              ) : null}
            </div>
          ))}
          {state.pending && state.pending !== 'load' ? (
            <p className="row muted" role="status"><span className="spinner" aria-hidden="true" />{t('dreamer.working')}</p>
          ) : null}
        </div>
      </div>
      <footer className="dreamer-footer">
        <div className="dreamer-composer">
          {error ? <Banner tone="danger">{error}</Banner> : null}
          {!state.loaded ? (
            <div className="row dreamer-load">
              <p className="muted grow">{t('dreamer.loadHint')}</p>
              <Button variant="primary" icon="dreamer" loading={state.pending === 'load'} disabled={!!state.pending}
                onClick={() => void session.load()}>{t('dreamer.load')}</Button>
              <Button variant="ghost" onClick={() => go('models')}>{t('nav.models')}</Button>
            </div>
          ) : <form className="stack" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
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
              <Button type="button" variant="ghost" icon="upload" loading={uploading} disabled={busy} onClick={() => file.current?.click()}>{t('dreamer.attach')}</Button>
              <Button type="button" variant="ghost" icon="image" disabled={busy || !draft.trim()} onClick={() => void submit('image')}>{t('dreamer.image')}</Button>
              <Button type="button" variant="ghost" icon="video" disabled={busy || !draft.trim()} onClick={() => void submit('video')}>{t('dreamer.video')}</Button>
              <div className="grow" />
              <Button type="submit" variant="primary" disabled={busy || (!draft.trim() && !image)}>{t('dreamer.send')}</Button>
            </div>
          </form>}
        </div>
      </footer>
    </section>
  );
}
