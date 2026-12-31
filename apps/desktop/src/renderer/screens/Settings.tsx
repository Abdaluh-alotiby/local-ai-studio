import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { DesktopSettings } from '../../shared/contract';
import { changeLanguage, errorText } from '../i18n';
import { api, connCall, confirmDialog, las, setSettings, toast, useStudio } from '../lib';
import { Banner, Button, Card, Section, Segmented, Toggle } from '../ui';

export default function Settings() {
  const { t } = useTranslation();
  const settings = useStudio((s) => s.settings);
  const conn = useStudio((s) => s.conn);
  const info = useStudio((s) => s.info);
  const set = useStudio((s) => s.set);
  const [hwChanged, setHwChanged] = useState(false);
  if (!settings) return null;

  async function patch(p: Partial<DesktopSettings>) {
    try {
      const next = await setSettings(p);
      set({ settings: next });
      if (p.language) await changeLanguage(p.language);
    } catch (e) { toast(errorText(e), 'error'); }
  }

  const keys: [string, string][] = [
    ['Ctrl+Enter', t('settings.keys.generate')], ['Esc', t('settings.keys.cancel')], ['Ctrl+1 … Ctrl+7', t('settings.keys.screens')],
    ['← →', t('settings.keys.browse')], ['F', t('settings.keys.fav')], ['Delete', t('settings.keys.del')], ['Ctrl+F, /', t('settings.keys.search')],
  ];

  return (
    <div className="screen settings">
      <header className="toolbar"><h1>{t('nav.settings')}</h1></header>
      <div className="grid-scroll two-col">
        <div className="stack">
          <Section title={t('settings.appearance')}>
            <Card>
              <div className="label">{t('settings.theme')}</div>
              <Segmented value={settings.theme} onChange={(theme) => void patch({ theme })}
                options={(['system', 'dark', 'light'] as const).map((v) => ({ value: v, label: t(`settings.${v}`) }))} />
              <div className="label">{t('settings.language')}</div>
              <Segmented value={settings.language} onChange={(language) => void patch({ language })}
                options={[{ value: 'en', label: t('settings.english') }, { value: 'ar', label: t('settings.arabic') }]} />
            </Card>
          </Section>

          <Section title={t('settings.behaviour')}>
            <Card>
              <Toggle label={t('settings.notifications')} checked={settings.notifications} onChange={(v) => void patch({ notifications: v })} />
              <Toggle label={t('dreamer.title')} checked={settings.dreamerEnabled}
                onChange={(dreamerEnabled) => void patch({ dreamerEnabled })} />
              <Toggle label={t('settings.startOnLaunch')} checked={settings.startBackendOnLaunch} onChange={(v) => void patch({ startBackendOnLaunch: v })} />
              <Toggle label={t('settings.closeToTray')} checked={settings.closeToTray} onChange={(v) => void patch({ closeToTray: v })} />
            </Card>
          </Section>

          <Section title={t('settings.gpu')}>
            <Card>
              <Toggle label={t('settings.hwAccel')} hint={t('settings.hwAccelHint')} checked={settings.hardwareAcceleration}
                onChange={(v) => { setHwChanged(true); void patch({ hardwareAcceleration: v }); }} />
              {hwChanged ? (
                <Banner action={<Button small variant="primary" onClick={() => void las().app({ action: 'relaunch' })}>{t('settings.relaunch')}</Button>}>
                  {t('settings.relaunchNeeded')}
                </Banner>
              ) : null}
            </Card>
          </Section>
        </div>

        <div className="stack">
          <Section title={t('settings.connection')}>
            <Card>
              <dl className="small">
                <dt>{t('settings.server')}</dt><dd className="mono">{conn?.baseUrl ?? '—'} ({conn?.mode === 'remote' ? t('conn.remote') : t('conn.local')})</dd>
                <dt>{t('settings.device')}</dt><dd className="mono">{conn?.deviceId ?? '—'}</dd>
              </dl>
              <div className="row">
                {conn?.mode === 'remote' ? <Button onClick={() => void connCall({ action: 'useLocal' }).catch((e: unknown) => toast(errorText(e), 'error'))}>{t('conn.useLocal')}</Button> : null}
                <Button variant="danger" onClick={() => void confirmDialog({ title: t('settings.forget'), body: t('settings.forgetConfirm'), confirm: t('settings.forget'), danger: true })
                  .then((ok) => { if (ok) connCall({ action: 'forget' }).catch((e: unknown) => toast(errorText(e), 'error')); })}>{t('settings.forget')}</Button>
              </div>
              {conn?.accountMode ? <Button variant="danger" onClick={() => void confirmDialog({
                title: t('settings.deleteAccount'), body: t('settings.deleteAccountConfirm'),
                confirm: t('settings.deleteAccount'), danger: true,
              }).then(async (ok) => {
                if (!ok) return;
                try { await api.deleteAccount(); await connCall({ action: 'forget' }); }
                catch (e) { toast(errorText(e), 'error'); }
              })}>{t('settings.deleteAccount')}</Button> : null}
            </Card>
          </Section>

          <Section title={t('settings.shortcuts')}>
            <Card>
              <dl className="keys">{keys.map(([k, v]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>)}</dl>
            </Card>
          </Section>

          <Section title={t('settings.about')}>
            <Card>
              <p>{t('settings.version', { version: info?.version ?? '' })}</p>
              <p className="muted small mono">Electron {info?.electron} · Chromium {info?.chrome} · Node {info?.node}</p>
              <p className="small">{info?.safeStorage ? t('settings.secure') : t('settings.insecure')}</p>
              <p className="muted small">{t('settings.privacy')}</p>
            </Card>
          </Section>
        </div>
      </div>
    </div>
  );
}
