import { useQuery } from '@tanstack/react-query';
import { usePreventRemove } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, ScrollView, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { id, newLayer } from '@las/core';
import type { PixelAsset, PixelProject } from '@las/types';

import { Editor, type EditTarget } from '@/components/pixel/Editor';
import { Generation } from '@/components/pixel/Generation';
import { AssetOptions, CreateAsset, DraftField, ThemeOptions } from '@/components/pixel/Options';
import { Scene } from '@/components/pixel/Scene';
import { Banner, Button, Card, Chip, Field, Row, Text } from '@/components/ui';
import { errorMessage } from '@/i18n';
import { api } from '@/lib/api';
import { confirmAction } from '@/lib/confirm';
import { pickImage, uploadPart } from '@/lib/media';
import { sharePixelArchive } from '@/lib/pixelFiles';
import { usePixelProject } from '@/lib/pixelProject';
import { useSession } from '@/state/session';

const panels = ['editor', 'generate', 'scene', 'theme'] as const;
type Panel = typeof panels[number];
const noTarget: EditTarget = { frameId: '', layerId: '', selection: null };

export default function PixelStudio() {
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const device = api.deviceId;
  const [drawing, setDrawing] = useState(false);
  const [project, setProject] = useState<PixelProject | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const projects = useQuery({ queryKey: ['pixel-projects', device], queryFn: () => api.pixelProjects() });

  async function load(projectId?: string) {
    setBusy(true);
    setError(null);
    try {
      setProject(projectId ? await api.openPixelProject(projectId) : await api.createPixelProject(name.trim()));
      setName('');
      void projects.refetch();
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  return <ScrollView scrollEnabled={!drawing} keyboardShouldPersistTaps="handled"
    contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32, gap: 12, width: '100%', maxWidth: 720, alignSelf: 'center' }}>
    {project ? <Workspace key={`${project.id}:${project.revision}`} initial={project}
      viewport={Math.max(80, Math.min(440, width - 72))} onDraw={setDrawing} refresh={() => void projects.refetch()}
      close={() => setProject(null)} reload={() => void load(project.id)} reloading={busy} /> : <>
      <Card style={{ gap: 10 }}>
        <Field label={t('pixel.projectName')} accessibilityLabel={t('pixel.projectName')}
          value={name} maxLength={100} onChangeText={setName} />
        <Button title={t('pixel.newProject')} disabled={!name.trim() || busy} onPress={() => void load()} />
      </Card>
      {projects.isPending || busy ? <ActivityIndicator /> : null}
      {projects.error ? <Banner tone="danger" title={errorMessage(projects.error)} action={
        <Button compact title={t('common.retry')} onPress={() => void projects.refetch()} />} /> : null}
      {projects.data?.items.map((item) => <Card key={item.id} onPress={busy ? undefined : () => void load(item.id)}
        accessibilityLabel={t('pixel.openProject', { name: item.name })}>
        <Text variant="bodyStrong">{item.name}</Text>
      </Card>)}
    </>}
    {error ? <Banner tone="danger" title={error} /> : null}
  </ScrollView>;
}

function Workspace({ initial, viewport, onDraw, refresh, close, reload, reloading }: {
  initial: PixelProject; viewport: number; onDraw: (drawing: boolean) => void;
  refresh: () => void; close: () => void; reload: () => void; reloading: boolean;
}) {
  const { t } = useTranslation();
  const { draft, status, failure, edit, flush } = usePixelProject(initial, api.deviceId, refresh);
  const paired = useSession((session) => session.paired);
  const [panel, setPanel] = useState<Panel>('editor');
  const [adding, setAdding] = useState(false);
  const [target, setTarget] = useState<EditTarget>(noTarget);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const doc = draft.document;
  const asset = doc.assets.find((item) => item.id === doc.selected_asset_id) ?? doc.assets[0];

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : errorMessage(e)); }
    finally { setBusy(false); }
  }

  function select(assetId: string) {
    setTarget(noTarget);
    setPanel('editor');
    edit((current) => current.selected_asset_id === assetId ? current : { ...current, selected_asset_id: assetId });
  }

  function add(next: PixelAsset) {
    edit((current) => ({ ...current, assets: [...current.assets, next], selected_asset_id: next.id }));
    setTarget(noTarget);
    setPanel('editor');
    setAdding(false);
  }

  function change(id: string, apply: (item: PixelAsset) => PixelAsset) {
    edit((current) => ({ ...current, assets: current.assets.map((item) => item.id === id && !item.approved ? apply(item) : item) }));
  }

  function importImage(conversion: boolean) {
    if (!asset) return;
    const frame = asset.frames.find((item) => item.id === target.frameId) ?? asset.frames[0]!;
    void run(async () => {
      const picked = await pickImage('library', 1);
      if (!picked) return;
      await flush();
      const result = await api.importPixel(draft.id, asset.id, await uploadPart(picked), conversion);
      const layer = newLayer(t(conversion ? 'pixel.convertPhoto' : 'pixel.importSprite'), result.rgba);
      change(asset.id, (current) => ({ ...current, frames: current.frames.map((item) =>
        item.id === frame.id && item.layers.length < 12 ? { ...item, layers: [...item.layers, layer] } : item) }));
      setTarget({ frameId: frame.id, layerId: layer.id, selection: null });
    });
  }

  function exportZip(selected?: PixelAsset) {
    void run(async () => {
      await flush();
      const { archive } = await api.exportPixel(draft.id, selected?.id);
      await sharePixelArchive(archive, selected?.name ?? draft.name, t('pixel.shareUnavailable'));
    });
  }

  function confirmDiscard(action: () => void) {
    confirmAction(t('pixel.discardEdits'), t('pixel.discardEditsBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('pixel.discard'), style: 'destructive', onPress: action },
    ]);
  }

  usePreventRemove(paired && !leaving && status !== 'saved', ({ repeat }) => {
    const leave = () => { setLeaving(true); repeat(); };
    if (status === 'error') confirmDiscard(leave);
    else void flush().then(leave, () => confirmDiscard(leave));
  });

  const linked = !!asset && (doc.assets.some((item) => item.master_id === asset.id || item.reference_id === asset.id) ||
    doc.scene.background_id === asset.id || doc.scene.placements.some((item) => item.asset_id === asset.id));
  const activeFrame = asset?.frames.find((item) => item.id === target.frameId) ?? asset?.frames[0];
  return <>
    <Card style={{ gap: 10 }}>
      <Row style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <Button compact variant="secondary" title={t('pixel.projects')} disabled={busy || reloading || status === 'saving'}
          onPress={() => status === 'error' ? confirmDiscard(close) : close()} />
        <Text variant="caption" tone={status === 'error' ? 'danger' : 'secondary'}>{t(`pixel.${status}`)}</Text>
      </Row>
      <DraftField label={t('pixel.projectName')} value={draft.name} maxLength={100}
        onCommit={(name) => { if (name.trim()) edit((value) => value, name.trim()); }} />
      <Row style={{ flexWrap: 'wrap' }}>
        <Button compact variant="secondary" title={t('pixel.newAsset')} disabled={doc.assets.length >= 150 || busy}
          onPress={() => setAdding(!adding)} />
        <Button compact variant="secondary" title={t('pixel.exportProject')} disabled={!asset || busy} onPress={() => exportZip()} />
        <Button compact variant="secondary" title={t('pixel.exportAsset')} disabled={!asset || busy} onPress={() => exportZip(asset)} />
      </Row>
      <ScrollView horizontal keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 6 }}>
        {doc.assets.map((item) => <Chip key={item.id} label={item.name} selected={item.id === asset?.id} disabled={busy}
          onPress={() => select(item.id)} />)}
      </ScrollView>
    </Card>
    {status === 'error' ? <Banner tone="danger" title={t('pixel.saveFailed')}
      body={failure instanceof Error ? failure.message : errorMessage(failure)} action={<Row style={{ flexWrap: 'wrap' }}>
        <Button compact variant="secondary" title={t('common.retry')} onPress={() => void run(flush)} />
        <Button compact variant="secondary" title={t('pixel.reload')} disabled={reloading} onPress={() => confirmDiscard(reload)} />
      </Row>} /> : null}
    {error ? <Banner tone="danger" title={error} /> : null}
    {adding ? <CreateAsset create={add} close={() => setAdding(false)} /> : null}
    <Row style={{ flexWrap: 'wrap' }}>
      {panels.map((item) => <Chip key={item} label={t(`pixel.${item}`)} selected={item === panel} disabled={busy}
        onPress={() => setPanel(item)} />)}
    </Row>
    {panel === 'editor' && asset ? <>
      <Row style={{ flexWrap: 'wrap' }}>
        {asset.approved ? <Button compact title={t('pixel.duplicate')} disabled={doc.assets.length >= 150 || busy}
          onPress={() => add({ ...asset, id: id(), approved: false, name: `${asset.name} ${t('pixel.copySuffix')}`.slice(0, 100),
            frames: asset.frames.map((frame) => ({ ...frame, id: id(), layers: frame.layers.map((layer) => ({ ...layer, id: id() })) })) })} /> : <>
          <Button compact variant="secondary" title={t('pixel.importSprite')} disabled={busy || (activeFrame?.layers.length ?? 0) >= 12}
            onPress={() => importImage(false)} />
          <Button compact variant="secondary" title={t('pixel.convertPhoto')} disabled={busy || (activeFrame?.layers.length ?? 0) >= 12}
            onPress={() => importImage(true)} />
          <Button compact variant="secondary" title={t('pixel.approve')} disabled={busy} onPress={() => confirmAction(t('pixel.approve'),
            t('pixel.approveBody'), [{ text: t('common.cancel'), style: 'cancel' }, { text: t('pixel.approve'),
              onPress: () => change(asset.id, (item) => ({ ...item, approved: true })) }])} />
        </>}
      </Row>
      <View pointerEvents={busy ? 'none' : 'auto'} style={{ gap: 12 }}>
        <Editor key={asset.id} asset={asset} width={viewport} target={target} onTarget={setTarget} onDraw={onDraw}
          change={(apply) => change(asset.id, apply)} />
        {asset.approved ? <Text tone="secondary">{t('pixel.approved')}</Text> : <>
          <AssetOptions key={asset.id} asset={asset} doc={doc} edit={(apply) => change(asset.id, apply)} />
          <Button compact variant="secondary" title={t('pixel.deleteAsset')} disabled={linked}
            onPress={() => confirmAction(t('pixel.deleteAsset'), asset.name, [
              { text: t('common.cancel'), style: 'cancel' },
              { text: t('common.delete'), style: 'destructive', onPress: () => {
                edit((current) => ({ ...current, selected_asset_id: null, assets: current.assets.filter((item) => item.id !== asset.id) }));
                setTarget(noTarget);
              } },
            ])} />
        </>}
      </View>
    </> : null}
    {panel === 'editor' && !asset ? <Text tone="secondary">{t('pixel.noAssets')}</Text> : null}
    {panel === 'generate' ? <Generation key={asset?.id} project={draft.id} doc={doc} asset={asset} edit={edit} flush={flush} target={target} /> : null}
    {panel === 'scene' ? <Scene scene={doc.scene} assets={doc.assets} width={viewport}
      change={(scene) => edit((current) => ({ ...current, scene }))} open={select} /> : null}
    {panel === 'theme' ? <ThemeOptions doc={doc} edit={edit} /> : null}
  </>;
}
