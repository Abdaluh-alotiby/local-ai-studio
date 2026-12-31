import { useMutation, useQuery } from '@tanstack/react-query';
import * as Application from 'expo-application';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, View } from 'react-native';
import type { ServerSettings } from '@las/types';

import { Screen } from '@/components/Screen';
import { Banner, Card, Chip, Divider, ListItem, Row, Section, Segmented, SwitchRow, Text } from '@/components/ui';
import { applyDirection, errorMessage, resolveLanguage, type Language } from '@/i18n';
import i18n from '@/i18n';
import { api } from '@/lib/api';
import { confirmAction } from '@/lib/confirm';
import { queryClient, qk } from '@/lib/queryClient';
import { usePrefs } from '@/state/prefs';
import { useSession } from '@/state/session';
import { toast } from '@/state/toast';

const IDLE_CHOICES = [0, 5, 10, 15, 30, 60] as const;

export default function Settings() {
  const { t } = useTranslation();
  const server = useSession((s) => s.server);
  const accountMode = useSession((s) => s.accountMode);
  const forget = useSession((s) => s.forget);
  const prefs = usePrefs();
  const [restartNote, setRestartNote] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const info = useQuery({ queryKey: qk.system, queryFn: () => api.systemInfo(), refetchInterval: 10_000 });
  const settings = useQuery({ queryKey: qk.settings, queryFn: () => api.settings() });
  const storage = useQuery({ queryKey: qk.storage, queryFn: () => api.storage() });

  const patch = useMutation({
    mutationFn: (p: { idle_unload_minutes: number }) => api.patchSettings(p),
    onMutate: async (p) => {
      const prev = queryClient.getQueryData<ServerSettings>(qk.settings);
      if (prev) queryClient.setQueryData(qk.settings, { ...prev, ...p });
      return { prev };
    },
    onError: (e, _p, ctx) => { if (ctx?.prev) queryClient.setQueryData(qk.settings, ctx.prev); toast(errorMessage(e), 'error'); },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: qk.settings }),
  });

  const paused = settings.data?.queue_paused ?? info.data?.queue.paused ?? false;
  const toggleQueue = async () => {
    try {
      await (paused ? api.resumeQueue() : api.pauseQueue());
      await queryClient.invalidateQueries({ queryKey: qk.settings });
      await queryClient.invalidateQueries({ queryKey: qk.system });
    } catch (e) { toast(errorMessage(e), 'error'); }
  };
  const unloadNow = async () => {
    try { await api.unloadAll(); toast(t('settings.unloadRequested'), 'success'); void queryClient.invalidateQueries({ queryKey: qk.models }); }
    catch (e) { toast(errorMessage(e), 'error'); }
  };

  const setLanguage = (lang: 'system' | Language) => {
    prefs.set({ language: lang });
    const resolved = resolveLanguage(lang);
    void i18n.changeLanguage(resolved);
    if (applyDirection(resolved)) setRestartNote(true);
  };

  const confirmForget = () => {
    confirmAction(t('settings.forget'), t('settings.forgetConfirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('settings.forget'), style: 'destructive', onPress: async () => {
        try {
          await forget();
          queryClient.clear();
          toast(t('settings.forgetDone'), 'success');
        } catch (e) { toast(errorMessage(e), 'error'); }
      } },
    ]);
  };

  const confirmDeleteAccount = () => {
    confirmAction(t('settings.deleteAccount'), t('settings.deleteAccountConfirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('settings.deleteAccount'), style: 'destructive', onPress: async () => {
        try {
          await api.deleteAccount();
          await forget();
          queryClient.clear();
        } catch (e) { toast(errorMessage(e), 'error'); }
      } },
    ]);
  };

  const w = info.data?.worker;
  const engineUp = info.data ? info.data.inference.comfyui.ok : w?.comfyui_up ?? false;
  const idle = settings.data?.idle_unload_minutes;

  return (
    <Screen title={t('tabs.settings')} refreshing={refreshing} onRefresh={async () => {
      setRefreshing(true);
      await Promise.all([info.refetch(), settings.refetch(), storage.refetch()]);
      setRefreshing(false);
    }}>
      <Section title={t('settings.server')}>
        <Card style={{ paddingVertical: 4 }}>
          <ListItem icon="server" title={server?.name ?? '—'} subtitle={server?.active ?? null} />
          <Divider />
          <ListItem title={t('settings.version')} right={<Text variant="mono" tone="secondary">{info.data?.server.version ?? '—'}</Text>} />
          <Divider />
          <ListItem title={t('settings.gpu')} subtitle={info.data?.gpu.name ?? null} />
          <Divider />
          <ListItem title={t('settings.worker')}
            right={<Text variant="label" tone={w?.online ? 'success' : 'danger'}>{w?.online ? t('settings.running') : t('settings.stopped')}</Text>} />
          <Divider />
          <ListItem title={t('settings.engine')}
            subtitle={w?.comfyui_restarts ? t('settings.restarts', { count: w.comfyui_restarts }) : null}
            right={<Text variant="label" tone={engineUp ? 'success' : 'danger'}>
              {engineUp ? t('settings.running') : t('settings.stopped')}</Text>} />
          <Divider />
          {!accountMode ? <><ListItem icon="phone" title={t('settings.devices')} onPress={() => router.push('/devices')} /><Divider /></> : null}
          <ListItem icon="queue" title={t('settings.history')} onPress={() => router.push('/history')} />
          {!accountMode ? <><Divider /><ListItem icon="logs" title={t('settings.logs')} onPress={() => router.push('/logs')} /></> : null}
        </Card>
        <Text variant="caption" tone="tertiary">{t('settings.tailscaleHint')}</Text>
      </Section>

      <Section title={t('settings.studio')}>
        <Card style={{ paddingVertical: 4 }}>
          <ListItem icon="image" title={t('pixel.title')} onPress={() => router.push('/pixel')} />
        </Card>
        <Card style={{ gap: 12 }}>
          <Text variant="label">{t('settings.idleUnload')}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {IDLE_CHOICES.map((m) => (
              <Chip key={m} label={m === 0 ? t('settings.never') : t('settings.minutes', { count: m })}
                selected={idle === m} disabled={idle === undefined} onPress={() => patch.mutate({ idle_unload_minutes: m })} />
            ))}
          </ScrollView>
        </Card>
        <Card style={{ paddingVertical: 4 }}>
          <ListItem icon={paused ? 'play' : 'pause'} title={paused ? t('settings.resumeQueue') : t('settings.pauseQueue')}
            subtitle={info.data ? t('settings.queueState', { running: info.data.queue.running, queued: info.data.queue.queued }) : null}
            onPress={() => void toggleQueue()} />
          {!accountMode ? <><Divider /><ListItem icon="bolt" title={t('settings.unloadNow')} onPress={() => void unloadNow()} /></> : null}
        </Card>
      </Section>

      <Section title={t('settings.appearance')}>
        <Card style={{ gap: 14 }}>
          <Text variant="label">{t('settings.theme')}</Text>
          <Segmented value={prefs.theme} onChange={(v) => prefs.set({ theme: v })}
            options={[{ value: 'system', label: t('settings.system') }, { value: 'dark', label: t('settings.dark') }, { value: 'light', label: t('settings.light') }]} />
          <Text variant="label">{t('settings.language')}</Text>
          <Segmented value={prefs.language} onChange={setLanguage}
            options={[{ value: 'system', label: t('settings.system') }, { value: 'en', label: t('settings.english') }, { value: 'ar', label: t('settings.arabic') }]} />
          {restartNote ? <Banner tone="info" icon="info" title={t('settings.restartNeeded')} /> : null}
        </Card>
        <Card style={{ paddingVertical: 4 }}>
          <SwitchRow title={t('settings.notifications')} value={prefs.notifyOnComplete} onChange={(v) => prefs.set({ notifyOnComplete: v })} />
          <Divider />
          <SwitchRow title={t('dreamer.title')} value={prefs.dreamerEnabled} onChange={(dreamerEnabled) => prefs.set({ dreamerEnabled })} />
          <Divider />
          <SwitchRow title={t('settings.haptics')} value={prefs.haptics} onChange={(v) => prefs.set({ haptics: v })} />
        </Card>
      </Section>

      {storage.data ? (
        <Section title={t('settings.storage')}>
          <Card style={{ gap: 10 }}>
            {Object.entries(storage.data).map(([k, s]) => (
              <Row key={k} style={{ justifyContent: 'space-between' }}>
                <View style={{ flex: 1 }}>
                  <Text variant="label" style={{ textTransform: 'capitalize' }}>{k}</Text>
                  <Text variant="caption" tone="tertiary" numberOfLines={1}>{s.path}</Text>
                </View>
                <Text variant="mono" tone="secondary">{t('settings.free', { free: s.free_gb.toFixed(0), total: s.total_gb.toFixed(0) })}</Text>
              </Row>
            ))}
          </Card>
        </Section>
      ) : null}

      <Section title={t('settings.about')}>
        <Card style={{ gap: 6 }}>
          <Text variant="body">{t('settings.app', { version: `${Application.nativeApplicationVersion ?? '0.1.0'} (${Application.nativeBuildVersion ?? '1'})` })}</Text>
          <Text variant="caption" tone="secondary">{t('settings.privacy')}</Text>
        </Card>
        <Card style={{ paddingVertical: 4 }}>
          <ListItem title={t('settings.forget')} destructive onPress={confirmForget} />
          {accountMode ? <><Divider /><ListItem title={t('settings.deleteAccount')} destructive onPress={confirmDeleteAccount} /></> : null}
        </Card>
      </Section>
    </Screen>
  );
}
