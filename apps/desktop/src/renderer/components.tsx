import { useEffect } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { canCancel, canRetry, estimateSamplingRemaining, formatDuration, isHeldByPause, progressView, type StepHistory } from '@las/core';
import type { Job, Media } from '@las/types';

import { mediaUrl, previewUrl } from '../shared/contract';
import { api, confirmDialog, las, mediaCall, qk, queryClient, toast, useStudio } from './lib';
import { errorText } from './i18n';
import { Button, Icon, Progress } from './ui';

const prepared = new Set<string>();
/** Download the file into the drag cache before the drag starts (startDrag must be synchronous). */
export function prepareDrag(id: string): void {
  if (prepared.has(id)) return;
  prepared.add(id);
  void mediaCall({ action: 'prepareDrag', id }).catch(() => prepared.delete(id));
}

/** Gallery-style thumbnail: draggable out of the app (as a real file) and into Create. */
export function MediaThumb({ media, selected, onClick, onDoubleClick, size, noDrag }:
{ media: Pick<Media, 'id' | 'kind' | 'prompt' | 'duration_s'>; selected?: boolean; onClick?: (e: React.MouseEvent) => void;
  onDoubleClick?: () => void; size?: 'sm' | 'md'; /** In the trash the file is not where a drag would look. */ noDrag?: boolean }) {
  return (
    <button type="button" className={`thumb ${size ?? 'md'}${selected ? ' selected' : ''}`} draggable={!noDrag}
      onMouseDown={() => !noDrag && prepareDrag(media.id)} onMouseEnter={() => !noDrag && media.kind === 'image' && prepareDrag(media.id)}
      onDragStart={(e) => {
        e.preventDefault(); // a native OS drag replaces the HTML one: Explorer, Discord, Photoshop… get the file
        if (!noDrag) las().startDrag(media.id);
      }}
      onClick={onClick} onDoubleClick={onDoubleClick} aria-pressed={selected} title={media.prompt ?? ''}>
      <img src={mediaUrl(media.id, 'thumbnail')} alt={media.prompt ?? ''} loading="lazy" draggable={false} />
      {media.kind === 'video' ? (
        <span className="badge"><Icon name="play" size={11} filled />{media.duration_s ? `${media.duration_s.toFixed(1)}s` : ''}</span>
      ) : null}
      {selected ? <span className="check"><Icon name="check" size={14} /></span> : null}
    </button>
  );
}

export function stageText(t: TFunction, job: Job): string {
  const stage = String(job.stage ?? job.status);
  return t(`job.stages.${stage}`, { defaultValue: stage });
}

export function jobErrorText(t: TFunction, job: Job): string {
  const code = job.error?.code ?? 'unknown';
  return t(`job.errors.${code}`, { defaultValue: job.error?.message ?? t('job.errors.unknown') });
}

export async function cancelJob(job: Job, t: TFunction, ask = true): Promise<void> {
  if (ask && !(await confirmDialog({ title: t('job.cancelConfirm'), confirm: t('job.stop'), danger: true }))) return;
  try { useStudio.getState().upsertJobs([await api.cancelJob(job.id)]); } catch (e) { toast(errorText(e), 'error'); }
}

/** Remove a finished job from the history; the pictures or videos it made go to the trash (recoverable). */
export async function deleteJob(job: Job, t: TFunction): Promise<void> {
  const n = job.result_media_ids.length;
  const ok = await confirmDialog({
    title: t('job.deleteTitle'), confirm: t('job.delete'), danger: true,
    body: n ? t('job.deleteBody') : t('job.deleteBodyEmpty'),
  });
  if (!ok) return;
  try {
    await api.deleteJob(job.id);
    const { [job.id]: _gone, ...rest } = useStudio.getState().jobs; // the job.deleted event does this too
    useStudio.getState().set({ jobs: rest });
    void queryClient.invalidateQueries({ queryKey: qk.jobs });
    void queryClient.invalidateQueries({ queryKey: qk.media });
    toast(n ? t('job.deletedMedia') : t('job.deleted'), 'success', { label: t('common.undo'), run: () => void undoDeleteJob(job.id, t) });
  } catch (e) { toast(errorText(e), 'error'); }
}

/** Undo for deleteJob: the job comes back to the history and its pictures or videos out of the trash. */
async function undoDeleteJob(id: string, t: TFunction): Promise<void> {
  try {
    useStudio.getState().upsertJobs([await api.restoreJob(id)]);
    void queryClient.invalidateQueries({ queryKey: qk.jobs });
    void queryClient.invalidateQueries({ queryKey: qk.media });
    toast(t('common.restored'), 'success');
  } catch (e) { toast(errorText(e), 'error'); }
}

/** One job: stage, real progress (never invented), live preview, results and actions. */
export function JobCard({ job, history, big, onOpen }: { job: Job; history?: StepHistory; big?: boolean; onOpen?: (m: string) => void }) {
  const { t } = useTranslation();
  const eventPreview = useStudio((s) => s.previews[job.id]);
  const bust = job.preview_version ?? eventPreview;
  const accountMode = useStudio((s) => s.conn?.status === 'connected' && !!s.conn.accountMode);
  const queueScreen = useStudio((s) => s.screen === 'queue');
  const go = useStudio((s) => s.go);
  const view = progressView(job);
  const remaining = view.kind === 'determinate' && history
    ? estimateSamplingRemaining(history, view.totalSteps, view.samplerIndex, view.samplerCount) : null;
  const running = view.kind !== 'done';
  const failed = job.status === 'failed' || job.status === 'interrupted';
  // A paused queue holds waiting jobs: say so and offer Resume, instead of a busy bar that never moves.
  const held = isHeldByPause(job, useStudio((s) => s.telemetry?.queue.paused));
  const resume = () => void api.resumeQueue().catch((e: unknown) => toast(errorText(e), 'error'));

  // Older account gateways omit preview_version, so keep their existing visible-job probe.
  const hasPreviewMetadata = job.preview_version !== undefined;
  useEffect(() => {
    if (hasPreviewMetadata || !accountMode || job.status !== 'generating' || (!big && !queueScreen)) return;
    let active = true;
    const probe = () => {
      const at = Date.now();
      const image = new Image();
      image.onload = () => {
        if (active) useStudio.setState((s) => ({ previews: { ...s.previews, [job.id]: at } }));
      };
      image.src = previewUrl(job.id, at);
    };
    probe();
    const timer = setInterval(probe, 3000);
    return () => { active = false; clearInterval(timer); };
  }, [hasPreviewMetadata, accountMode, big, job.id, job.status, queueScreen]);

  return (
    <div className={`job${big ? ' big' : ''}${failed ? ' failed' : ''}`} data-job={job.id}>
      <div className="job-media">
        {job.result_media_ids.length ? (
          <div className="results">
            {job.result_media_ids.map((id) => (
              <MediaThumb key={id} media={{ id, kind: job.task.endsWith('video') ? 'video' : 'image', prompt: String(job.params.prompt ?? ''), duration_s: null }}
                size={big ? 'md' : 'sm'} onClick={() => onOpen?.(id)} />
            ))}
          </div>
        ) : running && bust ? (
          <img className="preview" src={previewUrl(job.id, bust)} alt={t('create.live')} />
        ) : (
          <div className="placeholder">{held ? <Icon name="pause" size={28} /> : running ? <span className="spinner big" />
            : <Icon name={failed ? 'alert' : 'image'} size={28} />}</div>
        )}
        {running && bust && !job.result_media_ids.length ? <span className="live-badge">{t('create.live')}</span> : null}
      </div>
      <div className="job-body">
        <div className="row between">
          <strong className="truncate">{String(job.params.prompt ?? '') || job.model_id}</strong>
          <span className={`status ${held ? 'paused' : job.status}`}>{held ? t('job.paused') : stageText(t, job)}</span>
        </div>
        <div className="muted small truncate">{job.model_id}{job.preset ? ` · ${t(`create.presets.${job.preset}`, { defaultValue: job.preset })}` : ''}</div>
        {held ? (
          <div className="muted small paused-hint">
            {t('job.pausedHint')}{job.queue_position ? ` · ${t('job.position', { position: job.queue_position })}` : ''}
          </div>
        ) : running ? (
          <>
            <Progress value={view.kind === 'determinate' ? view.fraction : null} />
            <div className="muted small">
              {view.kind === 'determinate' && view.step != null && view.totalSteps
                ? t('job.step', { step: view.step, total: view.totalSteps }) : ''}
              {view.kind === 'determinate' && view.samplerCount && view.samplerCount > 1
                ? ` · ${t('job.pass', { index: (view.samplerIndex ?? 0) + 1, count: view.samplerCount })}` : ''}
              {remaining !== null ? ` · ${t('job.remaining', { time: formatDuration(remaining) })}` : ''}
              {job.status === 'queued' && job.queue_position ? t('job.position', { position: job.queue_position }) : ''}
            </div>
          </>
        ) : failed ? <div className="error small">{jobErrorText(t, job)}</div> : null}
        <div className="row">
          {held ? <Button small variant="primary" icon="play" onClick={resume}>{t('job.resume')}</Button> : null}
          {canCancel(job) ? <Button small variant="ghost" icon="stop" onClick={() => void cancelJob(job, t)}>{t('job.cancel')}</Button> : null}
          {canRetry(job) ? (
            <Button small variant="ghost" icon="refresh" onClick={() => void api.retryJob(job.id)
              .then((r) => useStudio.getState().upsertJobs([r.job])).catch((e: unknown) => toast(errorText(e), 'error'))}>
              {t('job.retry')}
            </Button>
          ) : null}
          {!running ? <Button small variant="ghost" icon="sliders" onClick={() => go('create', { fromJob: job.id })}>{t('job.reuse')}</Button> : null}
          {!running ? <Button small variant="ghost" icon="trash" onClick={() => void deleteJob(job, t)}>{t('job.delete')}</Button> : null}
        </div>
      </div>
    </div>
  );
}
