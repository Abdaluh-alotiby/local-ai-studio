import { useQuery } from '@tanstack/react-query';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  canCancel, canRetry, estimateSamplingRemaining, formatDuration, isHeldByPause, isTerminal, progressView, type StepHistory,
} from '@las/core';
import { JOB_STAGES, type Job, type JobStatus } from '@las/types';

import { AuthImage } from '@/components/AuthImage';
import { Icon } from '@/components/Icon';
import { confirmDeleteJob, isVideoTask, jobPrompt, resumeQueue, useJobThumb } from '@/components/JobCard';
import { Banner, Button, Card, EmptyState, ProgressBar, Row, Section, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { confirmAction } from '@/lib/confirm';
import { haptics } from '@/lib/haptics';
import { qk } from '@/lib/queryClient';
import { useJobs, type JobWarning } from '@/state/jobs';
import { useSession } from '@/state/session';
import { toast } from '@/state/toast';
import { useTheme } from '@/theme';

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

export default function JobScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTranslation();
  const job = useJobs((s) => s.jobs[id]);
  const history = useJobs((s) => s.history[id]);
  const warnings = useJobs((s) => s.warnings[id]);
  const online = useSession((s) => s.connection === 'online');
  const running = !!job && !isTerminal(job.status);
  const q = useQuery({
    queryKey: qk.job(id), queryFn: () => api.job(id),
    // The WebSocket keeps this live; poll only when it is down.
    refetchInterval: running && !online ? 3000 : false,
  });
  useEffect(() => { if (q.data) useJobs.getState().upsert([q.data]); }, [q.data]);

  const [cancelling, setCancelling] = useState(false);
  const now = useNow(running);
  const prevStatus = useRef<JobStatus | null>(null);

  useEffect(() => {
    if (!running) return;
    // Activation is async and may fail (no wake lock on some platforms); only release a lock we hold.
    const tag = `job-${id}`;
    let active = false;
    let disposed = false;
    activateKeepAwakeAsync(tag).then(() => {
      if (disposed) { try { deactivateKeepAwake(tag); } catch { /* already gone */ } } else active = true;
    }).catch(() => undefined);
    return () => {
      disposed = true;
      if (active) { try { deactivateKeepAwake(tag); } catch { /* already released */ } }
    };
  }, [running, id]);

  useEffect(() => {
    if (!job) return;
    if (prevStatus.current && !isTerminal(prevStatus.current) && isTerminal(job.status)) {
      if (job.status === 'completed') haptics.success(); else haptics.error();
    }
    prevStatus.current = job.status;
  }, [job]);

  if (!job) {
    if (q.isError) return <EmptyState icon="warning" title={t('job.notFound')} body={errorMessage(q.error)} />;
    return <View style={{ flex: 1, padding: 16 }}><ProgressBar value={null} /></View>;
  }

  return <JobView job={job} history={history} warnings={warnings} now={now} cancelling={cancelling} setCancelling={setCancelling} />;
}

function JobView({ job, history, warnings, now, cancelling, setCancelling }: {
  job: Job; history: StepHistory | undefined; warnings: JobWarning[] | undefined; now: number; cancelling: boolean;
  setCancelling: (v: boolean) => void;
}) {
  const { t } = useTranslation();
  const { c, radii } = useTheme();
  const insetsBottom = useSafeAreaInsets().bottom;
  const view = progressView(job);
  const held = isHeldByPause(job, useSession((s) => s.telemetry?.queue.paused));
  const thumb = useJobThumb(job);
  const params = job.params as Record<string, unknown>;
  const w = Number(params.width ?? 1);
  const h = Number(params.height ?? 1);
  const remaining = history ? estimateSamplingRemaining(history, job.total_steps, job.sampler_index, job.sampler_count) : null;
  const started = job.started_at ? Date.parse(job.started_at) : null;
  const ended = job.finished_at ? Date.parse(job.finished_at) : null;
  const elapsed = started ? ((ended ?? now) - started) / 1000 : null;
  const stageIndex = JOB_STAGES.indexOf(view.stage as (typeof JOB_STAGES)[number]);
  const output = job.result_media_ids[0];
  const video = isVideoTask(job.task);
  const openResult = () => { if (output) router.push({ pathname: '/media/[id]', params: { id: output } }); };

  const cancel = () => {
    confirmAction(t('job.cancelConfirm'), undefined, [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('job.cancel'), style: 'destructive', onPress: async () => {
        setCancelling(true);
        try { useJobs.getState().upsert([await api.cancelJob(job.id)]); } catch (e) { toast(errorMessage(e), 'error'); }
        finally { setCancelling(false); }
      } },
    ]);
  };
  const retry = async () => {
    try {
      const r = await api.retryJob(job.id);
      useJobs.getState().upsert([r.job]);
      router.replace({ pathname: '/job/[id]', params: { id: r.job.id } });
    } catch (e) { toast(errorMessage(e), 'error'); }
  };

  return (
    <>
      <Stack.Screen options={{ title: t(`job.stages.${view.stage}` as 'job.stages.queued') }} />
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insetsBottom + 32, gap: 20 }}>
        {/* A finished preview opens the result, like the button under it (the play badge looks tappable). */}
        <Pressable disabled={!(job.status === 'completed' && output)} onPress={openResult}
          accessibilityRole={job.status === 'completed' && output ? 'button' : undefined} accessibilityLabel={t('job.view')}
          style={({ pressed }) => ({ borderRadius: radii.lg, overflow: 'hidden', backgroundColor: c.surface,
            aspectRatio: Math.max(0.5, Math.min(2, w / h)), alignItems: 'center', justifyContent: 'center',
            opacity: pressed ? 0.85 : 1 })}>
          {job.status === 'completed' && output ? (
            <AuthImage path={`/api/v1/media/${output}/thumbnail`} cacheKey={`${output}-thumb`} style={{ width: '100%', height: '100%' }}
              contentFit="cover" accessibilityLabel={jobPrompt(job)} />
          ) : thumb ? (
            <AuthImage path={thumb.path} cacheKey={thumb.key} style={{ width: '100%', height: '100%' }} contentFit="cover"
              accessibilityLabel={t('job.preview')} />
          ) : (
            <View style={{ alignItems: 'center', gap: 10, padding: 24 }}>
              <Icon name={video ? 'video' : 'image'} size={36} color={c.textTertiary} />
              <Text variant="caption" tone="tertiary" style={{ textAlign: 'center' }}>{running(job) ? t('job.noPreview') : ''}</Text>
            </View>
          )}
          {job.status === 'completed' && output && video ? (
            <View style={{ position: 'absolute', width: 64, height: 64, borderRadius: 32, backgroundColor: c.overlay, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="play" size={28} color="#fff" />
            </View>
          ) : null}
        </Pressable>

        {view.kind !== 'done' ? (
          <View style={{ gap: 10 }} accessibilityLiveRegion="polite">
            <Row style={{ justifyContent: 'space-between' }}>
              <Text variant="heading">{held ? t('job.paused') : t(`job.stages.${view.stage}` as 'job.stages.queued')}</Text>
              {view.kind === 'determinate' ? <Text variant="mono" tone="signal">{Math.round(view.fraction * 100)}%</Text> : null}
            </Row>
            {held ? (
              <Banner tone="warning" icon="pause" title={t('job.pausedHint')}
                action={<Button compact icon="play" title={t('job.resume')} onPress={resumeQueue} />} />
            ) : <ProgressBar value={view.kind === 'determinate' ? view.fraction : null} height={8} />}
            <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <Text variant="caption" tone="secondary">
                {view.kind === 'determinate' && view.step !== null && view.totalSteps
                  ? [t('job.step', { step: view.step, total: view.totalSteps }),
                    view.samplerCount && view.samplerCount > 1 && view.samplerIndex !== null
                      ? t('job.pass', { index: view.samplerIndex + 1, count: view.samplerCount }) : null].filter(Boolean).join(' · ')
                  : job.status === 'queued' && job.queue_position ? t('job.position', { position: job.queue_position }) : ''}
              </Text>
              {elapsed !== null ? <Text variant="mono" tone="tertiary">{t('job.elapsed', { time: formatDuration(elapsed) })}</Text> : null}
            </Row>
            {view.stage === 'generating' ? (
              <View>
                <Text variant="body" tone="secondary">{remaining !== null ? t('job.remaining', { time: formatDuration(remaining) }) : t('job.measuring')}</Text>
                <Text variant="caption" tone="tertiary">{t('job.remainingNote')}</Text>
              </View>
            ) : null}
            <Row gap={6} style={{ flexWrap: 'wrap' }}>
              {JOB_STAGES.slice(1).map((s, i) => {
                const done = stageIndex > i + 1;
                const cur = stageIndex === i + 1;
                return (
                  <View key={s} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3,
                    borderRadius: radii.pill, backgroundColor: cur ? c.accentSoft : 'transparent' }}>
                    {done ? <Icon name="check" size={11} color={c.success} /> : null}
                    <Text variant="caption" tone={cur ? 'accent' : done ? 'secondary' : 'tertiary'}>{t(`job.stages.${s}`)}</Text>
                  </View>
                );
              })}
            </Row>
            <Text variant="caption" tone="tertiary">{t('job.keepAwake')}</Text>
          </View>
        ) : null}

        {warnings?.length && running(job) ? (
          <Banner tone="warning" title={t(`job.warnings.${warnings[warnings.length - 1]!.code}` as 'job.warnings.low_vram',
            { defaultValue: warnings[warnings.length - 1]!.message })} />
        ) : null}

        {job.status === 'failed' || job.status === 'interrupted' ? (
          <Banner tone="danger" title={t('job.failedTitle')}
            body={t(`job.errors.${job.error?.code ?? 'unknown'}` as 'job.errors.unknown', { defaultValue: job.error?.message ?? t('job.errors.unknown') })} />
        ) : null}

        <View style={{ gap: 10 }}>
          {job.status === 'completed' && output ? (
            <Button icon={video ? 'play' : 'image'} title={t('job.view')} onPress={openResult} />
          ) : null}
          {canCancel(job) ? <Button variant="danger" icon="stop" title={cancelling ? t('job.cancelling') : t('job.cancel')} loading={cancelling} onPress={cancel} /> : null}
          {canRetry(job) ? <Button icon="retry" title={t('job.retry')} onPress={() => void retry()} /> : null}
          {isTerminal(job.status) ? (
            <Button variant="secondary" icon="sparkles" title={t('job.variation')}
              onPress={() => router.push({ pathname: '/create', params: { from: job.id } })} />
          ) : null}
          {isTerminal(job.status) ? (
            <Button variant="secondary" icon="trash" title={t('job.delete')}
              onPress={() => confirmDeleteJob(job, t, () => router.back())} />
          ) : null}
        </View>

        <Section title={t('media.settings')}>
          <Card style={{ gap: 8 }}>
            {jobPrompt(job) ? <Text variant="body" selectable>{jobPrompt(job)}</Text> : null}
            <Text variant="caption" tone="secondary">
              {[job.model_id, t(`models.tasks.${job.task}`), job.preset,
                params.width && params.height ? `${String(params.width)}×${String(params.height)}` : null,
                params.frames ? `${String(params.frames)}f` : null, params.steps ? `${String(params.steps)} steps` : null,
                params.seed !== undefined ? `seed ${String(params.seed)}` : null].filter(Boolean).join(' · ')}
            </Text>
          </Card>
        </Section>
      </ScrollView>
    </>
  );
}

const running = (j: Job) => !isTerminal(j.status);
