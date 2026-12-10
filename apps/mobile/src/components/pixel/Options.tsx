import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { directions, kinds, newAsset, type AssetKind, type Doc } from '@las/core';
import type { PixelAsset } from '@las/types';

import { Button, Card, Chip, Field, Row, Stepper, Text } from '@/components/ui';

export function DraftField({ label, value, onCommit, maxLength, multiline, keyboardType }: {
  label: string; value: string; onCommit: (value: string) => void; maxLength?: number;
  multiline?: boolean; keyboardType?: 'number-pad';
}) {
  const [draft, setDraft] = useState<string | null>(null);
  function commit() {
    if (draft !== null && draft !== value) onCommit(draft);
    setDraft(null);
  }
  return <Field label={label} accessibilityLabel={label} value={draft ?? value} maxLength={maxLength}
    onChangeText={setDraft} onBlur={commit} multiline={multiline} keyboardType={keyboardType} />;
}

export function CreateAsset({ create, close }: { create: (asset: PixelAsset) => void; close: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<AssetKind>('character');
  const [width, setWidth] = useState('32');
  const [height, setHeight] = useState('32');
  const dimensions = [Number(width), Number(height)];
  const valid = name.trim() && dimensions.every((value) => Number.isInteger(value) && value >= 1 && value <= 1024);
  return <Card style={{ gap: 10 }}>
    <Field label={t('pixel.assetName')} accessibilityLabel={t('pixel.assetName')} value={name} maxLength={100} onChangeText={setName} />
    <Row style={{ flexWrap: 'wrap' }}>
      {kinds.map((item) => <Chip key={item} label={t(`pixel.kind.${item}`)} selected={item === kind}
        onPress={() => setKind(item)} />)}
    </Row>
    <Field label={t('pixel.width')} accessibilityLabel={t('pixel.width')} value={width} onChangeText={setWidth} keyboardType="number-pad" />
    <Field label={t('pixel.height')} accessibilityLabel={t('pixel.height')} value={height} onChangeText={setHeight} keyboardType="number-pad" />
    <Row>
      <Button title={t('common.create')} disabled={!valid} onPress={() => create(newAsset(name.trim(), kind, Number(width), Number(height)))} />
      <Button title={t('common.cancel')} variant="secondary" onPress={close} />
    </Row>
  </Card>;
}

export function AssetOptions({ asset, doc, edit }: {
  asset: PixelAsset; doc: Doc; edit: (apply: (asset: PixelAsset) => PixelAsset) => void;
}) {
  const { t } = useTranslation();
  const masters = doc.assets.filter((item) => item.approved && item.kind === 'character' &&
    item.width === asset.width && item.height === asset.height);
  const views = doc.assets.filter((item) => item.approved && item.kind === 'view' && item.master_id === asset.master_id &&
    item.direction === asset.direction && item.width === asset.width && item.height === asset.height);
  const subtype = asset.kind === 'view' || asset.kind === 'animation';
  return <Card style={{ gap: 10 }}>
    <DraftField label={t('pixel.assetName')} value={asset.name} maxLength={100}
      onCommit={(name) => { if (name.trim()) edit((item) => ({ ...item, name: name.trim() })); }} />
    <DraftField label={t('pixel.notes')} value={asset.notes} maxLength={1000} multiline onCommit={(notes) => edit((item) => ({ ...item, notes }))} />
    {subtype ? <>
      <Text variant="label">{t('pixel.direction')}</Text>
      <Row style={{ flexWrap: 'wrap' }}>
        {directions.map((item) => <Chip key={item} label={t(`pixel.facing.${item}`)} selected={asset.direction === item}
          onPress={() => edit((value) => ({ ...value, direction: item, reference_id: null }))} />)}
      </Row>
      <Text variant="label">{t('pixel.master')}</Text>
      <Row style={{ flexWrap: 'wrap' }}>
        <Chip label={t('common.none')} selected={!asset.master_id} onPress={() => edit((value) => ({ ...value, master_id: null, reference_id: null }))} />
        {masters.map((item) => <Chip key={item.id} label={item.name} selected={asset.master_id === item.id}
          onPress={() => edit((value) => ({ ...value, master_id: item.id, reference_id: null }))} />)}
      </Row>
      {asset.kind === 'animation' ? <>
        <DraftField label={t('pixel.animationName')} value={asset.animation ?? ''} maxLength={80}
          onCommit={(animation) => edit((item) => ({ ...item, animation: animation.trim() || null }))} />
        <Text variant="label">{t('pixel.initialView')}</Text>
        <Row style={{ flexWrap: 'wrap' }}>
          <Chip label={t('common.none')} selected={!asset.reference_id} onPress={() => edit((value) => ({ ...value, reference_id: null }))} />
          {views.map((item) => <Chip key={item.id} label={item.name} selected={asset.reference_id === item.id}
            onPress={() => edit((value) => ({ ...value, reference_id: item.id }))} />)}
        </Row>
      </> : null}
    </> : null}
    {asset.kind === 'tileset' ? <>
      <Stepper label={t('pixel.tileWidth')} value={asset.tile_width} min={1} max={asset.width} step={1}
        onChange={(tile_width) => edit((item) => ({ ...item, tile_width }))} />
      <Stepper label={t('pixel.tileHeight')} value={asset.tile_height} min={1} max={asset.height} step={1}
        onChange={(tile_height) => edit((item) => ({ ...item, tile_height }))} />
    </> : null}
  </Card>;
}

export function ThemeOptions({ doc, edit }: { doc: Doc; edit: (apply: (doc: Doc) => Doc) => void }) {
  const { t } = useTranslation();
  function field(patch: Partial<Doc['theme']>) {
    edit((current) => ({ ...current, theme: { ...current.theme, ...patch } }));
  }
  return <Card style={{ gap: 12 }}>
    <DraftField label={t('pixel.themeDescription')} value={doc.theme.description} maxLength={900} multiline
      onCommit={(description) => field({ description })} />
    <DraftField label={t('pixel.palette')} value={doc.theme.palette.join(', ')} maxLength={320} onCommit={(value) => {
      const palette = value.split(/[\s,]+/).filter((item) => /^#[0-9a-f]{6}$/i.test(item)).slice(0, 32);
      field({ palette });
    }} />
    <Stepper label={t('pixel.pixelScale')} value={doc.theme.pixel_scale} min={1} max={32} step={1}
      onChange={(pixel_scale) => field({ pixel_scale })} />
    <DraftField label={t('pixel.lighting')} value={doc.theme.lighting} maxLength={180} onCommit={(lighting) => field({ lighting })} />
    <DraftField label={t('pixel.details')} value={doc.theme.details} maxLength={400} multiline onCommit={(details) => field({ details })} />
    <Text variant="label">{t('pixel.references')}</Text>
    {doc.assets.filter((asset) => asset.approved).map((item) => {
      const ref = doc.theme.references.find((value) => value.asset_id === item.id);
      return <Row key={item.id} style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <Chip label={item.name} selected={!!ref} disabled={!ref && doc.theme.references.length >= 20}
          onPress={() => field({ references: ref ? doc.theme.references.filter((value) => value.asset_id !== item.id) :
            [...doc.theme.references, { asset_id: item.id, guide: '' }] })} />
        {ref ? <DraftField label={t('pixel.referenceGuide')} value={ref.guide} maxLength={300}
          onCommit={(guide) => field({ references: doc.theme.references.map((value) => value.asset_id === item.id ? { ...value, guide } : value) })} /> : null}
      </Row>;
    })}
  </Card>;
}
