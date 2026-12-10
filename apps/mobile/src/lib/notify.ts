import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import type { Job } from '@las/types';

import i18n from '@/i18n';

let configured = false;

/** Local notifications only (no push service, no Apple push entitlement needed). */
export function configureNotifications(): void {
  if (configured || Platform.OS === 'web') return;
  configured = true;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false,
    }),
  });
}

export async function ensureNotificationPermission(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return true;
  if (!current.canAskAgain) return false;
  return (await Notifications.requestPermissionsAsync()).granted;
}

export async function notifyJobFinished(job: Job): Promise<void> {
  if (Platform.OS === 'web') return;
  const perm = await Notifications.getPermissionsAsync();
  if (!perm.granted) return;
  const ok = job.status === 'completed';
  const video = job.task === 'image_to_video' || job.task === 'text_to_video' || job.task === 'video_extend';
  await Notifications.scheduleNotificationAsync({
    content: {
      title: ok ? (video ? i18n.t('notify.videoReady') : i18n.t('notify.imageReady')) : i18n.t('notify.failed'),
      body: ok ? i18n.t('notify.tapToOpen') : (job.error?.message ?? ''),
      data: { jobId: job.id },
    },
    trigger: null,
  });
}
