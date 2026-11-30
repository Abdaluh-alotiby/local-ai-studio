import { useQuery, useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { PairingCode } from '@las/types';

import { errorText } from '../i18n';
import { api, confirmDialog, qk, relTime, toast, useStudio } from '../lib';
import { Button, Card, Section } from '../ui';

/** Pairing host: a single-use code + QR for phones, and the list of paired devices with revoke. */
export default function Devices() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const local = useStudio((s) => s.conn?.mode === 'local');
  const devices = useQuery({ queryKey: qk.devices, queryFn: () => api.devices(), refetchInterval: 15_000 });
  const [code, setCode] = useState<PairingCode | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());

  useEffect(() => { const h = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(h); }, []);
  useEffect(() => {
    if (!code) { setQr(null); return; }
    // Rendered locally: the pairing URI never leaves this process.
    void QRCode.toDataURL(code.qr_uri, { margin: 1, width: 280, errorCorrectionLevel: 'M' }).then(setQr);
  }, [code]);

  const left = code ? Math.max(0, Math.round((Date.parse(code.expires_at) - now) / 1000)) : 0;
  useEffect(() => { if (code && left === 0) void qc.invalidateQueries({ queryKey: qk.devices }); }, [code, left, qc]);

  async function makeCode() {
    setBusy(true);
    try { setCode(await api.pairingCode()); } catch (e) { toast(errorText(e), 'error'); } finally { setBusy(false); }
  }

  return (
    <div className="screen devices">
      <header className="toolbar"><h1>{t('nav.devices')}</h1></header>
      <div className="grid-scroll two-col">
        <Section title={t('devices.pairTitle')}>
          <Card>
            <p className="muted">{t('devices.pairHint')}</p>
            {!local ? <p className="warn small">{t('devices.localOnly')}</p> : null}
            {code && left > 0 ? (
              <div className="pairing">
                {qr ? <img className="qr" src={qr} alt="QR" width={280} height={280} /> : <span className="spinner big" />}
                <div className="stack">
                  <div className="code mono" aria-label={t('conn.code')}>{code.code}</div>
                  <div className="muted small">{t('devices.expires', { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` })}</div>
                  <div className="label">{t('devices.addresses')}</div>
                  <ul className="mono small">{code.urls.map((u) => <li key={u}>{u}</li>)}</ul>
                </div>
              </div>
            ) : code ? <p className="muted">{t('devices.expired')}</p> : null}
            <Button variant="primary" icon="link" loading={busy} disabled={!local} onClick={() => void makeCode()}>{t('devices.newCode')}</Button>
          </Card>
        </Section>
        <Section title={t('devices.list')}>
          <div className="stack">
            {(devices.data?.items ?? []).filter((d) => !d.revoked).map((d) => (
              <Card key={d.id} className="device">
                <div className="row between">
                  <div>
                    <strong>{d.name}</strong>
                    <div className="muted small">{d.platform} · {d.current ? t('devices.thisDevice') : t('devices.lastSeen', { time: relTime(d.last_seen_at, i18n.language) })}</div>
                  </div>
                  {!d.current ? (
                    <Button small variant="danger" onClick={() => void confirmDialog({
                      title: t('devices.revoke'), body: t('devices.revokeConfirm', { name: d.name }), confirm: t('devices.revoke'), danger: true,
                    }).then(async (ok) => {
                      if (!ok) return;
                      try { await api.revoke(d.id); toast(t('devices.revoked'), 'success'); void qc.invalidateQueries({ queryKey: qk.devices }); }
                      catch (e) { toast(errorText(e), 'error'); }
                    })}>{t('devices.revoke')}</Button>
                  ) : null}
                </div>
              </Card>
            ))}
          </div>
        </Section>
      </div>
    </div>
  );
}
