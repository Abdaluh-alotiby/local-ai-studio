import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { normalizePairingCode, normalizeServerUrl } from '@las/core';

import { pairCode, serverUrl } from '../../shared/contract';
import { errorText } from '../i18n';
import { backendCall, connCall, StudioError, toast, useStudio } from '../lib';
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
  const [account, setAccount] = useState(!!conn?.accountMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [verify, setVerify] = useState(false);

  const normUrl = normalizeServerUrl(url)?.replace(/\/+$/, '') ?? null;
  const normCode = normalizePairingCode(code);
  const urlOk = !!normUrl && serverUrl(normUrl);
  const codeOk = pairCode(normCode);
  const accountUrl = normUrl ?? conn?.baseUrl;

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

        {!account && !conn?.accountMode ? <Card>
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
        </Card> : null}

        {account || conn?.accountMode ? <Card>
          <h3>{t('conn.accountTitle')}</h3>
          <p className="muted small">{t('conn.accountHint')}</p>
          <form className="stack" onSubmit={(e) => {
            e.preventDefault();
            if (!accountUrl) return;
            if (verify) void run('verify', async () => {
              await connCall({ action: 'accountVerify', url: accountUrl, email, code: otp });
              setVerify(false);
              await connCall({ action: 'accountLogin', url: accountUrl, email, password });
            });
            else void run('login', async () => {
              try { await connCall({ action: 'accountLogin', url: accountUrl, email, password }); }
              catch (e) {
                if (e instanceof StudioError && e.code === 'email_unverified') setVerify(true);
                throw e;
              }
            });
          }}>
            <Field label={t('conn.address')}><input value={url || conn?.baseUrl || ''}
              onChange={(e) => setUrl(e.target.value)} spellCheck={false} dir="ltr" /></Field>
            <Field label={t('conn.accountEmail')}><input type="email" value={email} onChange={(e) => setEmail(e.target.value)}
              autoComplete="email" required /></Field>
            <Field label={t('conn.accountPassword')}><input type="password" value={password}
              onChange={(e) => setPassword(e.target.value)} autoComplete={verify ? 'new-password' : 'current-password'}
              minLength={8} required /></Field>
            {verify ? <Field label={t('conn.accountCode')}><input value={otp} onChange={(e) => setOtp(e.target.value)}
              inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required /></Field> : null}
            <Button variant="primary" type="submit" loading={!!busy} disabled={!accountUrl}>
              {verify ? t('conn.accountVerify') : t('conn.accountLogin')}</Button>
            {!verify ? <Button type="button" loading={busy === 'register'} disabled={!accountUrl || !email || password.length < 8}
              onClick={() => accountUrl && void run('register', async () => {
                await connCall({ action: 'accountRegister', url: accountUrl, email, password });
                setVerify(true);
              })}>{t('conn.accountRegister')}</Button> : null}
            {verify ? <Button type="button" disabled={!accountUrl || !email || password.length < 8}
              onClick={() => accountUrl && void run('resend', () => connCall({ action: 'accountResend', url: accountUrl, email, password }))}>
              {t('conn.accountResend')}</Button> : null}
          </form>
        </Card> : null}

        {!account && !conn?.accountMode ? <Card>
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
        </Card> : null}
        {!conn?.accountMode ? <Button onClick={() => setAccount(!account)}>
          {account ? t('conn.pair') : t('conn.accountTitle')}</Button> : null}
      </div>
    </div>
  );
}
