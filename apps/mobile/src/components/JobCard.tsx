import type { TFunction } from 'i18next';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { estimateSamplingRemaining, formatDuration, isHeldByPause, isTerminal, progressView } from '@las/core';
import type { Job } from '@las/types';

import { AuthImage } from '@/components/AuthImage';
import { Icon } from '@/components/Icon';
import { Button, Card, ProgressBar, Row, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { confirmAction } from '@/lib/confirm';
import { queryClient, qk } from '@/lib/queryClient';
import { useJobs } from '@/state/jobs';
import { useSession } from '@/state/session';
import { toast } from '@/state/toast';
import { useTheme } from '@/theme';

/** Resume a paused queue from wherever a held job is shown. */
export const resumeQueue = (): void => {
  api.resumeQueue().catch((e: unknown) => toast(errorMessage(e), 'error'));
};

export const jobPrompt = (j: Job): string => String((j.params as Record<string, unknown>).prompt ?? '').trim();
export const isVideoTask = (task: Job['task']) =>
  task === 'image_to_video' || task === 'text_to_video' || task === 'video_extend';

/** Thumbnail path for a job: live preview, else its input image. */
export function useJobThumb(j: Job): { path: string; key: string } | null {
  const eventPreview = useJobs((s) => s.previews[j.id]);
  const out = j.result_media_ids[0];
  if (out) return { path: `/api/v1/media/${out}/thumbnail`, key: `${out}-thumb` };
  const previewAt = j.preview_version ?? eventPreview;
  if (previewAt && !isTerminal(j.status)) {
    return { path: `/api/v1/jobs/${j.id}/preview?t=${previewAt}`, key: `${j.id}-${previewAt}` };
  }
  const input = j.input_media_ids[0];
  if (input) return { path: `/api/v1/media/${input}/thumbnail`, key: `${input}-thumb` };
  return null;
}

/** Ask, then remove a finished job from the history; what it made moves to the trash (recoverable). */
export function confirmDeleteJob(job: Job, t: TFunction, after?: () => void): void {
  const made = job.result_media_ids.length;
  confirmAction(t('job.deleteTitle'), made ? t('job.deleteBody') : t('job.deleteBodyEmpty'), [
    { text: t('common.cancel'), style: 'cancel' },
    { text: t('job.delete'), style: 'destructive', onPress: async () => {
      try {
        await api.deleteJob(job.id);
        useJobs.setState((s) => { const { [job.id]: _gone, ...jobs } = s.jobs; return { jobs }; }); // the event does this too
        void queryClient.invalidateQueries({ queryKey: qk.jobs });
        void queryClient.invalidateQueries({ queryKey: ['media'] });
        toast(made ? t('job.deletedMedia') : t('job.deleted'), 'success', { label: t('common.undo'), onPress: () => void undoDeleteJob(job.id, t) });
        after?.();
      } catch (e) { toast(errorMessage(e), 'error'); }
    } },
  ]);
}

/** Undo for confirmDeleteJob: the job comes back to the history and its pictures or videos out of the trash. */
async function undoDeleteJob(id: string, t: TFunction): Promise<void> {
  try {
    const job = await api.restoreJob(id);
    useJobs.setState((s) => ({ jobs: { ...s.jobs, [job.id]: job } }));
    void queryClient.invalidateQueries({ queryKey: qk.jobs });
    void queryClient.invalidateQueries({ queryKey: ['media'] });
    toast(t('common.restored'), 'success');
  } catch (e) { toast(errorMessage(e), 'error'); }
}

export function JobCard({ job, deletable }: { job: Job; deletable?: boolean }) {
  const { t, i18n } = useTranslation();
  const { c, radii } = useTheme();
  const done = isTerminal(job.status);
  const stageTone = job.status === 'completed' ? 'success' : job.status === 'cancelled' ? 'tertiary'
    : job.status === 'failed' || job.status === 'interrupted' ? 'danger' : 'accent';
  const history = useJobs((s) => s.history[job.id]);
  const thumb = useJobThumb(job);
  const view = progressView(job);
  const remaining = history ? estimateSamplingRemaining(history, job.total_steps, job.sampler_index, job.sampler_count) : null;
  // A paused queue holds waiting jobs: say so and offer Resume, instead of a busy bar that never moves.
  const held = isHeldByPause(job, useSession((s) => s.telemetry?.queue.paused));
  const stage = held ? t('job.paused') : t(`job.stages.${view.stage}` as 'job.stages.queued');
  const detail = job.status === 'queued' && job.queue_position
    ? t('job.position', { position: job.queue_position })
    : view.kind === 'determinate' && view.step !== null && view.totalSteps
      ? t('job.step', { step: view.step, total: view.totalSteps })
      : null;
  return (
    <Card onPress={() => router.push({ pathname: '/job/[id]', params: { id: job.id } })}
      accessibilityLabel={`${stage}. ${jobPrompt(job)}`} style={{ padding: 12 }}>
      <Row gap={12}>
        <View style={{ width: 56, height: 56, borderRadius: radii.sm, overflow: 'hidden', backgroundColor: c.surfaceRaised,
          alignItems: 'center', justifyContent: 'center' }}>
          {thumb ? <AuthImage path={thumb.path} cacheKey={thumb.key} style={{ width: 56, height: 56 }} contentFit="cover" />
            : <Icon name={held ? 'pause' : isVideoTask(job.task) ? 'video' : 'image'} size={22} color={c.textTertiary} />}
        </View>
        <View style={{ flex: 1, gap: 6 }}>
          <Row style={{ justifyContent: 'space-between' }}>
            <Text variant="label" tone={held ? 'secondary' : stageTone}>{stage}</Text>
            {done ? <Text variant="caption" tone="tertiary">
              {new Date(job.finished_at ?? job.created_at).toLocaleString(i18n.language, { dateStyle: 'short', timeStyle: 'short' })}</Text>
              : remaining !== null ? <Text variant="mono" tone="secondary">~{formatDuration(remaining)}</Text>
              : detail ? <Text variant="caption" tone="secondary">{detail}</Text> : null}
          </Row>
          <Text variant="body" numberOfLines={1}>{jobPrompt(job) || t(`models.tasks.${job.task}`)}</Text>
          {held ? (
            <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }} gap={8}>
              <Text variant="caption" tone="secondary" style={{ flexShrink: 1 }}>{t('job.pausedHint')}</Text>
              <Button compact icon="play" title={t('job.resume')} onPress={resumeQueue} />
            </Row>
          ) : done ? (deletable ? (
            <Row style={{ justifyContent: 'flex-end' }}>
              <Button compact variant="secondary" icon="trash" title={t('job.delete')} onPress={() => confirmDeleteJob(job, t)} />
            </Row>
          ) : null) : <ProgressBar value={view.kind === 'determinate' ? view.fraction : null} />}
        </View>
      </Row>
    </Card>
  );
}
