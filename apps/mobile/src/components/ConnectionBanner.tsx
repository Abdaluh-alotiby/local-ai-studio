import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Banner, Button, Row } from '@/components/ui';
import { realtime } from '@/lib/realtime';
import { useSession } from '@/state/session';

/** Shows connection trouble only after it lasts a moment, so brief reconnects don't flash. */
export function ConnectionBanner() {
  const { t } = useTranslation();
  const connection = useSession((s) => s.connection);
  const authLost = useSession((s) => s.authLost);
  const name = useSession((s) => s.server?.name ?? 'PC');
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const bad = connection === 'offline' || connection === 'reconnecting';

  useEffect(() => {
    if (!bad) return;
    const timer = setTimeout(() => setVisible(true), 2500);
    return () => { clearTimeout(timer); setVisible(false); };
  }, [bad]);

  if (authLost) {
    return (
      <Banner tone="danger" title={t('connection.authLost')}
        action={<Button compact title={t('connection.pairAgain')} onPress={() => {
          void useSession.getState().forget().then(() => router.replace('/pair'));
        }} />} />
    );
  }
  if (!visible) return null;
  return (
    <Banner tone="warning" icon="offline" title={t('connection.unreachable', { name })} body={t('connection.unreachableHint')}
      action={(
        <Row>
          <Button compact variant="secondary" icon="retry" title={t('common.retry')} loading={busy} onPress={async () => {
            setBusy(true);
            try { if (await useSession.getState().reprobe()) realtime.kick(); } finally { setBusy(false); }
          }} />
        </Row>
      )} />
  );
}
