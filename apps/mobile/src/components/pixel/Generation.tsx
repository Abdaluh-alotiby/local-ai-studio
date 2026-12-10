import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { applyRegion, directions, isTerminal, newAsset, newFrame, newLayer, type Doc } from '@las/core';
import type { PixelAsset, PixelJob } from '@las/types';

import { Banner, Button, Card, Chip, Field, Row, Stepper, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { qk, queryClient } from '@/lib/queryClient';
import { useJobs } from '@/state/jobs';
import type { EditTarget } from './Editor';
import { Preview } from './PixelPreview';

type Review = { assetId: string; media: string[]; layers: ReturnType<typeof newLayer>[] };
type Action = 'insertLayer' | 'insertFrame' | 'replaceFrame' | 'applySelection' | 'saveAsAsset' | 'discard';
const actions: Action[] = ['saveAsAsset', 'insertFrame', 'insertLayer', 'replaceFrame', 'applySelection', 'discard'];

export function Generation({ project, doc, asset, edit, flush, target }: {
  project: string; doc: Doc; asset?: PixelAsset; edit: (change: (current: Doc) => Doc) => void;
  flush: () => Promise<void>; target: EditTarget;
}) {
  const { t } = useTranslation();
  const [choice, choose] = useState('');
  const [prompt, setPrompt] = useState('');
  const [count, setCount] = useState(1);
  const [motion, setMotion] = useState<'walk' | 'punch'>('walk');
  const [refs, setRefs] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [index, setIndex] = useState(0);
  const key = ['pixel-jobs', api.deviceId, project];
  const jobs = useQuery({ queryKey: key, queryFn: () => api.pixelJobs(project), refetchInterval: (query) =>
    query.state.data?.items.some((item) => !isTerminal(item.job.status)) ? 2000 : false });
  const models = useQuery({ queryKey: qk.models, queryFn: () => api.models() });
  const runtime = useQuery({ queryKey: ['pixel-runtime', api.deviceId], queryFn: () => api.pixelRuntime() });
  const options = (models.data?.items ?? []).filter((item) => item.installed && item.tasks.includes('text_to_image'));
  const nativeSize = !!asset && asset.width === asset.height && (runtime.data?.sizes ?? [16, 32]).includes(asset.width);
  const animation = asset?.kind === 'animation' || asset?.kind === 'view';
  const native = animation ? 'pixelsprite-animgpt' : 'pixelsprite-canvas-v2';
  const ready = nativeSize && (animation ? runtime.data?.anim_installed : runtime.data?.canvas_installed);
  const selected = choice === native && nativeSize || options.some((item) => item.id === choice)
    ? choice : ready ? native : options[0]?.id ?? '';
  const animated = selected === 'pixelsprite-animgpt';
  const master = doc.assets.find((item) => item.id === asset?.master_id && item.approved && item.kind === 'character');
  const eligible = !!asset && !!selected && (selected !== native || ready) && (animated
    ? !!asset.direction && master?.width === asset.width && master.height === asset.height : !!prompt.trim());

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : errorMessage(e)); }
    finally { setBusy(false); }
  }

  function track(items: PixelJob[]) {
    useJobs.getState().upsert(items.map((item) => item.job));
    void queryClient.invalidateQueries({ queryKey: key });
    void queryClient.invalidateQueries({ queryKey: qk.jobs });
  }

  function queue() {
    if (!asset || !eligible) return;
    void run(async () => {
      await flush();
      const result = await api.generatePixel(project, { asset_id: asset.id, model_id: selected,
        prompt: animated ? '' : prompt.trim(), count: animated ? 1 : count,
        motion: animated ? asset.kind === 'view' ? 'view' : motion : null,
        reference_ids: animated ? [] : doc.theme.references.filter((ref) => refs.includes(ref.asset_id)).map((ref) => ref.asset_id) });
      track(result.items);
    });
  }

  function inspect(item: PixelJob, media: string[]) {
    void run(async () => {
      const images = await Promise.all(media.map((mediaId) => api.pixelCandidate(project, item.job.id, mediaId)));
      setIndex(0);
      setReview({ assetId: item.asset_id, media, layers: images.map((image) => newLayer(t('pixel.candidate'), image.rgba)) });
    });
  }

  function queueDirections(master: PixelAsset, motion: 'view' | 'walk') {
    const targets = directions.map((direction): PixelAsset => {
      const view = doc.assets.findLast((item) => item.approved && item.kind === 'view' && item.master_id === master.id &&
        item.direction === direction && item.width === master.width && item.height === master.height);
      const name = `${master.name} ${t(`pixel.facing.${direction}`)} ${t(motion === 'walk' ? 'pixel.walk' : 'pixel.kind.view')}`;
      return { ...newAsset(name.slice(0, 100), motion === 'view' ? 'view' : 'animation', master.width, master.height),
        master_id: master.id, direction, animation: motion === 'walk' ? 'walk' : null,
        reference_id: motion === 'walk' ? view?.id ?? null : null };
    });
    void run(async () => {
      edit((current) => ({ ...current, assets: [...current.assets, ...targets] }));
      await flush();
      const failed: string[] = [];
      for (const next of targets) {
        try {
          track((await api.generatePixel(project, { asset_id: next.id, model_id: 'pixelsprite-animgpt', motion })).items);
        } catch (e) {
          failed.push(`${next.name}: ${e instanceof Error ? e.message : errorMessage(e)}`);
        }
      }
      if (failed.length) setError(failed.join('\n'));
    });
  }

  const reviewed = doc.assets.find((item) => item.id === review?.assetId);
  const sameAsset = reviewed?.id === asset?.id;
  const frame = reviewed?.frames.find((item) => sameAsset && item.id === target.frameId) ?? reviewed?.frames[0];
  const layer = frame?.layers.find((item) => sameAsset && item.id === target.layerId) ?? frame?.layers.at(-1);
  const selection = sameAsset ? target.selection : null;
  const candidate = review?.layers[index];

  function available(action: Action) {
    if (action === 'discard') return true;
    if (action === 'saveAsAsset') return doc.assets.length < 150;
    if (!review || !reviewed || reviewed.approved || !frame) return false;
    if (action === 'insertFrame') return reviewed.frames.length + review.layers.length <= 48;
    if (action === 'insertLayer') return frame.layers.length < 12;
    return action !== 'applySelection' || !!selection;
  }

  function apply(action: Action) {
    if (!review || !reviewed || !frame || !layer || !candidate || !available(action)) return;
    const all = action === 'insertFrame' || action === 'saveAsAsset' || action === 'discard';
    const used = all ? review.media : [review.media[index]!];
    edit((current) => {
      const dismissed = [...new Set([...current.dismissed, ...used])].slice(-3000);
      if (action === 'discard') return { ...current, dismissed };
      const frames = review.layers.map((item) => newFrame([item]));
      if (action === 'saveAsAsset') {
        const copy = newAsset(`${reviewed.name} ${t('pixel.candidate')}`.slice(0, 100), reviewed.kind, reviewed.width, reviewed.height);
        return { ...current, dismissed, assets: [...current.assets, { ...reviewed, ...copy, frames,
          pivot: reviewed.pivot, direction: reviewed.direction, animation: reviewed.animation, master_id: reviewed.master_id,
          reference_id: reviewed.reference_id, loop: reviewed.loop }] };
      }
      return { ...current, dismissed, assets: current.assets.map((item) => item.id !== reviewed.id ? item : {
        ...item, frames: item.frames.flatMap((entry) => {
          if (entry.id !== frame.id) return [entry];
          if (action === 'insertFrame') return [entry, ...frames];
          if (action === 'replaceFrame') return [{ ...entry, layers: [candidate] }];
          if (action === 'insertLayer') return [{ ...entry, layers: [...entry.layers, candidate] }];
          return selection ? [{ ...entry, layers: entry.layers.map((value) => value.id === layer.id ?
            applyRegion(value, candidate, item.width, item.height, selection) : value) }] : [entry];
        }),
      }) };
    });
    setReview(null);
  }

  return <>
    {asset ? <Card style={{ gap: 12 }}>
      <Text variant="label">{t('pixel.model')}</Text>
      <Row style={{ flexWrap: 'wrap' }}>
        {nativeSize ? <Chip label={animation ? 'AnimGPT' : 'Canvas v2'} selected={selected === native} onPress={() => choose(native)} /> : null}
        {options.map((item) => <Chip key={item.id} label={item.name} selected={selected === item.id} onPress={() => choose(item.id)} />)}
      </Row>
      {models.error || runtime.error ? <Text tone="danger">{errorMessage(models.error ?? runtime.error)}</Text> : null}
      {!selected || (selected === native && !ready) ? <Text tone="secondary">{t('pixel.installModel')}</Text> : null}
      {animated ? <>
        <Text tone="secondary">{t('pixel.animHelp')}</Text>
        {asset.kind === 'animation' ? <Row>
          <Chip label={t('pixel.walk')} selected={motion === 'walk'} onPress={() => setMotion('walk')} />
          <Chip label={t('pixel.punch')} selected={motion === 'punch'} onPress={() => setMotion('punch')} />
        </Row> : null}
      </> : <>
        <Field label={t('pixel.prompt')} accessibilityLabel={t('pixel.prompt')} multiline maxLength={1200}
          value={prompt} onChangeText={setPrompt} />
        <Stepper label={t('pixel.candidates')} value={count} min={1} max={4} step={1} onChange={setCount} />
        <Row style={{ flexWrap: 'wrap' }}>
          {doc.theme.references.map((ref) => <Chip key={ref.asset_id}
            label={doc.assets.find((item) => item.id === ref.asset_id)?.name ?? ref.asset_id} selected={refs.includes(ref.asset_id)}
            onPress={() => setRefs((items) => items.includes(ref.asset_id) ? items.filter((id) => id !== ref.asset_id) :
              [...items, ref.asset_id].slice(0, 10))} />)}
        </Row>
      </>}
      <Button title={t('pixel.queue')} disabled={!eligible || busy} onPress={queue} />
      {asset.kind === 'character' && asset.approved && nativeSize && runtime.data?.anim_installed ?
        <Row style={{ flexWrap: 'wrap' }}>
          <Button compact variant="secondary" title={t('pixel.fourViews')} disabled={busy || doc.assets.length > 146}
            onPress={() => queueDirections(asset, 'view')} />
          <Button compact variant="secondary" title={t('pixel.fourWalks')} disabled={busy || doc.assets.length > 146}
            onPress={() => queueDirections(asset, 'walk')} />
        </Row> : null}
      <Row style={{ flexWrap: 'wrap' }}>
        <Button compact variant="secondary" title={t('tabs.models')} onPress={() => router.push('/models')} />
        <Button compact variant="secondary" title={t('settings.history')} onPress={() => router.push('/history')} />
      </Row>
    </Card> : null}
    {error ? <Banner tone="danger" title={error} /> : null}
    {review && candidate && reviewed && frame ? <Card style={{ gap: 10 }}>
      <Text variant="bodyStrong">{t('pixel.review')} · {reviewed.name}</Text>
      <Row>
        {[frame.layers, [candidate]].map((layers, i) => <View key={i} style={{ flex: 1, gap: 4 }}>
          <Text variant="caption">{t(i ? 'pixel.candidate' : 'pixel.currentFrame')}</Text>
          <View style={{ width: '100%', aspectRatio: reviewed.width / reviewed.height }}>
            <Preview width={reviewed.width} height={reviewed.height} layers={layers}
              resolution={128} style={{ width: '100%', height: '100%' }} />
          </View>
        </View>)}
      </Row>
      {review.layers.length > 1 ? <Row style={{ flexWrap: 'wrap' }}>
        {review.layers.map((item, i) => <Chip key={item.id} label={t('pixel.frameNumber', { n: i + 1 })}
          selected={index === i} onPress={() => setIndex(i)} />)}
      </Row> : null}
      <Row style={{ flexWrap: 'wrap' }}>
        {actions.map((action) => <Button compact key={action} variant="secondary" title={t(`pixel.${action}`)}
          disabled={!available(action)} onPress={() => apply(action)} />)}
        <Button compact variant="secondary" title={t('common.close')} onPress={() => setReview(null)} />
      </Row>
    </Card> : null}
    {jobs.error ? <Banner tone="danger" title={errorMessage(jobs.error)} action={
      <Button compact variant="secondary" title={t('common.retry')} onPress={() => void jobs.refetch()} />} /> : null}
    {(jobs.data?.items ?? []).map((item) => {
      const owner = doc.assets.find((entry) => entry.id === item.asset_id);
      const outputs = item.job.result_media_ids.filter((media) => !doc.dismissed.includes(media));
      if (item.job.status === 'completed' && (!outputs.length || !owner)) return null;
      return <Card key={item.job.id} style={{ gap: 8 }}>
        <Text variant="bodyStrong">{owner?.name ?? t('pixel.formerAsset')} · {item.job.status}</Text>
        {item.job.error ? <Text tone="danger">{item.job.error.message}</Text> : null}
        <Row style={{ flexWrap: 'wrap' }}>
          <Button compact variant="secondary" title={t('pixel.jobDetails')}
            onPress={() => router.push({ pathname: '/job/[id]', params: { id: item.job.id } })} />
          {['failed', 'cancelled', 'interrupted'].includes(item.job.status) ? <Button compact variant="secondary"
            title={t('common.retry')} disabled={busy}
            onPress={() => void run(async () => track([await api.retryPixelJob(project, item.job.id)]))} /> : null}
          {item.job.status === 'completed' && outputs.length > 1 && item.job.model_id === 'pixelsprite-animgpt' ?
            <Button compact title={t('pixel.reviewSequence')} disabled={busy} onPress={() => inspect(item, outputs)} /> : null}
          {item.job.status === 'completed' ? outputs.map((media, i) => <Button compact key={media} variant="secondary"
            title={t('pixel.reviewCandidate', { n: i + 1 })} disabled={busy} onPress={() => inspect(item, [media])} />) : null}
        </Row>
      </Card>;
    })}
    {!jobs.isPending && !jobs.error && !jobs.data?.items.length ? <Text tone="secondary">{t('pixel.noJobs')}</Text> : null}
  </>;
}
