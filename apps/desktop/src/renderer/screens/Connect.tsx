import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { normalizePairingCode, normalizeServerUrl } from '@las/core';

import { pairCode, serverUrl } from '../../shared/contract';
import { errorText } from '../i18n';
import { backendCall, connCall, toast, useStudio } from '../lib';
import { Banner, Button, Card, Field } from '../ui';

/** Shown until the app is connected: local auto-pair (with server start) or pair with a remote PC by code. */
export default function Connect() {
  const { t } = useTranslation();
  const conn = useStudio((s) => s.conn);
  const backend = useStudio((s) => s.backend);
  const [url, setUrl] = useState(conn?.mode === 'remote' ? (conn.baseUrl ?? '') : '');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [tried, setTried] = useState(false);

  const normUrl = normalizeServerUrl(url)?.replace(/\/+$/, '') ?? null;
  const normCode = normalizePairingCode(code);
  const urlOk = !!normUrl && serverUrl(normUrl);
  const codeOk = pairCode(normCode);

  async function run(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    try { await fn(); } catch (e) { toast(errorText(e), 'error'); } finally { setBusy(null); }
  }

  const status = backend?.status;
  const connecting = conn?.status === 'connecting';
  return (
    <div className="connect">
      <div className="connect-inner">
        <img src="./icon.png" alt="" width={72} height={72} className="logo" />
        <h1>{t('conn.title')}</h1>
        <p className="muted">{t('conn.subtitle')}</p>

        {conn?.error && conn.status !== 'connecting' ? <Banner tone="warning">{errorText(conn.error)}</Banner> : null}

        <Card>
          <h3>{t('conn.useLocal')}</h3>
          <p className="muted small">{t('conn.useLocalHint')}</p>
          {status === 'not_found' ? (
            <>
              <p className="warn small">{t('conn.notFound')}</p>
              <Button loading={busy === 'root'} onClick={() => void run('root', () => backendCall('chooseRoot'))}>{t('conn.chooseFolder')}</Button>
            </>
          ) : status === 'stopped' || status === 'crashed' ? (
            <>
              <p className="small">{t('conn.serverStopped')}</p>
              <Button variant="primary" icon="play" loading={busy === 'start'} onClick={() => void run('start', () => backendCall('start'))}>{t('conn.startServer')}</Button>
            </>
          ) : (
            <Button variant="primary" loading={busy === 'local' || (connecting && conn?.mode === 'local') || status === 'starting'}
              onClick={() => void run('local', () => connCall({ action: 'useLocal' }))}>{t('conn.useLocal')}</Button>
          )}
          {status === 'starting' ? <p className="muted small">{t('backend.starting')}</p> : null}
        </Card>

        <Card>
          <h3>{t('conn.remoteTitle')}</h3>
          <form className="stack" onSubmit={(e) => {
            e.preventDefault();
            setTried(true);
            if (urlOk && codeOk && normUrl) void run('pair', () => connCall({ action: 'pair', url: normUrl, code: normCode }));
          }}>
            <Field label={t('conn.address')} error={tried && !urlOk ? t('conn.badAddress') : null}>
              <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={t('conn.addressHint')} spellCheck={false} dir="ltr" />
            </Field>
            <Field label={t('conn.code')} error={tried && !codeOk ? t('conn.badCode') : null} hint={t('conn.codeHelp')}>
              <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder={t('conn.codeHint')}
                className="mono" maxLength={9} spellCheck={false} dir="ltr" autoComplete="off" />
            </Field>
            <Button variant="secondary" type="submit" loading={busy === 'pair'}>{busy === 'pair' ? t('conn.pairing') : t('conn.pair')}</Button>
          </form>
        </Card>
      </div>
    </div>
  );
}
