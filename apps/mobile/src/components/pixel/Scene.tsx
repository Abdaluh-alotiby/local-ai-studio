import { memo, useEffect, useMemo, useState } from 'react';
import { View, type GestureResponderEvent } from 'react-native';
import { useTranslation } from 'react-i18next';
import { directions, id, type Direction, type Scene as SceneDocument } from '@las/core';
import type { PixelAsset, PixelPlacement } from '@las/types';

import { Button, Card, Chip, Row, Stepper, Text } from '@/components/ui';
import { useTheme } from '@/theme';
import { Preview } from './PixelPreview';

type Mode = 'tile' | 'object' | 'move' | 'erase';
const modes: Mode[] = ['tile', 'object', 'move', 'erase'];

function frameAt(asset: PixelAsset, elapsed: number) {
  const total = asset.frames.reduce((sum, f) => sum + f.duration_ms, 0);
  let remaining = asset.loop ? elapsed % total : Math.min(elapsed, total - 1);
  for (const frame of asset.frames) {
    if (remaining < frame.duration_ms) return frame;
    remaining -= frame.duration_ms;
  }
  return asset.frames[0]!;
}

const Placed = memo(function Placed({ asset, item, grid, scale, clock }: {
  asset: PixelAsset; item?: PixelPlacement; grid: number; scale: number; clock: number;
}) {
  const tile = item?.layer === 'tile';
  const x = item ? item.x - (tile ? 0 : asset.pivot.x) : 0;
  const y = item ? item.y - (tile ? 0 : asset.pivot.y) : 0;
  const crop = useMemo(() => tile ? {
    x: item.tile_x * asset.tile_width, y: item.tile_y * asset.tile_height,
    width: asset.tile_width, height: asset.tile_height,
  } : undefined, [tile, item, asset.tile_width, asset.tile_height]);
  const w = (tile ? grid : asset.width) * scale;
  const h = (tile ? grid : asset.height) * scale;
  const frame = frameAt(asset, clock);
  return <View style={{ position: 'absolute', left: x * scale, top: y * scale, width: w, height: h }}>
    <Preview width={asset.width} height={asset.height} layers={frame.layers} crop={crop}
      resolution={Math.min(384, Math.max(1, Math.ceil(Math.max(w, h))))} style={{ width: '100%', height: '100%' }} />
  </View>;
});

export function Scene({ scene, assets, width, change, open }: {
  scene: SceneDocument; assets: PixelAsset[]; width: number;
  change: (scene: SceneDocument) => void; open: (id: string) => void;
}) {
  const { t } = useTranslation();
  const { c } = useTheme();
  const [brush, setBrush] = useState('');
  const [mode, setMode] = useState<Mode>('tile');
  const [selected, setSelected] = useState('');
  const [direction, setDirection] = useState<Direction>('front');
  const [col, setCol] = useState(0);
  const [row, setRow] = useState(0);
  const [playing, play] = useState(false);
  const [clock, setClock] = useState(0);
  const lookup = useMemo(() => new Map(assets.map((item) => [item.id, item])), [assets]);
  const ordered = useMemo(() => [...scene.placements].sort((a, b) =>
    Number(a.layer === 'object') - Number(b.layer === 'object') || a.y - b.y), [scene.placements]);
  const active = scene.placements.find((item) => item.id === selected);
  const source = lookup.get(brush);
  const background = lookup.get(scene.background_id ?? '');
  const w = scene.width * scene.grid;
  const h = scene.height * scene.grid;
  const scale = width / Math.max(w, h);
  const maxCol = source ? Math.floor(source.width / source.tile_width) - 1 : 0;
  const maxRow = source ? Math.floor(source.height / source.tile_height) - 1 : 0;

  useEffect(() => {
    if (!playing) return;
    const start = Date.now();
    const timer = setInterval(() => setClock(Date.now() - start), 60);
    return () => clearInterval(timer);
  }, [playing]);

  function place(e: GestureResponderEvent) {
    const x = Math.min(w - 1, Math.max(0, Math.floor(e.nativeEvent.locationX / scale)));
    const y = Math.min(h - 1, Math.max(0, Math.floor(e.nativeEvent.locationY / scale)));
    const tile = { x: Math.floor(x / scene.grid) * scene.grid, y: Math.floor(y / scene.grid) * scene.grid };
    const excludeTile = (item: PixelPlacement) => item.layer !== 'tile' || item.x !== tile.x || item.y !== tile.y;
    if (mode === 'erase') {
      change({ ...scene, placements: scene.placements.filter(excludeTile) });
    } else if (mode === 'move' && active) {
      change({ ...scene, placements: scene.placements.map((item) => item.id === active.id ?
        { ...item, ...(item.layer === 'tile' ? tile : { x, y }) } : item) });
    } else if (source && (mode === 'object' || (mode === 'tile' && source.kind === 'tileset'))) {
      const previous = mode === 'tile' ? scene.placements.filter(excludeTile) : scene.placements;
      if (previous.length >= 4096 || (mode === 'tile' && (col > maxCol || row > maxRow))) return;
      const placement = { ...mode === 'tile' ? tile : { x, y }, id: id(), asset_id: source.id,
        layer: mode, tile_x: col, tile_y: row, direction };
      change({ ...scene, placements: [...previous, placement] });
      setSelected(placement.id);
    }
  }

  const facing = (value: Direction) => {
    setDirection(value);
    if (active) change({ ...scene, placements: scene.placements.map((item) => item.id === active.id ?
      { ...item, direction: value } : item) });
  };

  return <Card style={{ gap: 12 }}>
    <Stepper label={t('pixel.width')} value={scene.width} min={1} max={64} step={1} onChange={(width) => change({ ...scene, width })} />
    <Stepper label={t('pixel.height')} value={scene.height} min={1} max={64} step={1} onChange={(height) => change({ ...scene, height })} />
    <Stepper label={t('pixel.tileSize')} value={scene.grid} min={1} max={64} step={1} onChange={(grid) => change({ ...scene, grid })} />
    <Text variant="label">{t('pixel.kind.background')}</Text>
    <Row style={{ flexWrap: 'wrap' }}>
      <Chip label={t('common.none')} selected={!background} onPress={() => change({ ...scene, background_id: null })} />
      {assets.filter((item) => item.kind === 'background').map((item) => <Chip key={item.id} label={item.name}
        selected={background?.id === item.id} onPress={() => change({ ...scene, background_id: item.id })} />)}
    </Row>
    <Row style={{ flexWrap: 'wrap' }}>
      {modes.map((item) => <Chip key={item} label={t(`pixel.${item}`)} selected={item === mode} onPress={() => setMode(item)} />)}
      <Button compact variant="secondary" title={t(playing ? 'pixel.pause' : 'pixel.play')}
        onPress={() => { setClock(0); play(!playing); }} />
    </Row>
    {mode === 'tile' || mode === 'object' ? <>
      <Text variant="label">{t('pixel.brush')}</Text>
      <Row style={{ flexWrap: 'wrap' }}>
        {assets.filter((item) => mode !== 'tile' || item.kind === 'tileset').map((item) => <Chip key={item.id} label={item.name}
          selected={source?.id === item.id} onPress={() => { setBrush(item.id); setCol(0); setRow(0); }} />)}
      </Row>
      {mode === 'tile' && source?.kind === 'tileset' ? <>
        <Stepper label={t('pixel.tileColumn')} value={col} min={0} max={maxCol} step={1} onChange={setCol} />
        <Stepper label={t('pixel.tileRow')} value={row} min={0} max={maxRow} step={1} onChange={setRow} />
      </> : null}
    </> : null}
    <View testID="pixel-scene-canvas" accessibilityLabel={t('pixel.scene')}
      onStartShouldSetResponder={() => true} onResponderRelease={place}
      style={{ width: w * scale, height: h * scale, overflow: 'hidden', alignSelf: 'center',
        backgroundColor: c.surfaceRaised, borderWidth: 1, borderColor: c.border, direction: 'ltr' }}>
      <View pointerEvents="none" style={{ position: 'absolute', inset: 0 }}>
        {background ? <Placed asset={background} grid={scene.grid} scale={scale} clock={clock} /> : null}
        {ordered.map((item) => {
          const actor = lookup.get(item.asset_id);
          if (!actor) return null;
          const variant = item.layer === 'object' && actor.kind === 'character' ?
            assets.findLast((value) => value.approved && value.master_id === actor.id && value.direction === item.direction &&
              value.kind === (playing ? 'animation' : 'view')) : undefined;
          const display = variant ?? actor;
          return item.layer === 'tile' && ((item.tile_x + 1) * display.tile_width > display.width ||
            (item.tile_y + 1) * display.tile_height > display.height) ? null :
            <Placed key={item.id} item={item} asset={display} grid={scene.grid} scale={scale} clock={clock} />;
        })}
        {active ? <View style={{ position: 'absolute', left: active.x * scale - 3, top: active.y * scale - 3,
          width: 7, height: 7, borderRadius: 4, backgroundColor: c.accent }} /> : null}
      </View>
    </View>
    <Row style={{ flexWrap: 'wrap' }}>
      {directions.map((item) => <Chip key={item} label={t(`pixel.facing.${item}`)} selected={(active?.direction ?? direction) === item}
        onPress={() => facing(item)} />)}
    </Row>
    {ordered.length ? <Text variant="label">{t('pixel.placements')}</Text> : null}
    <Row style={{ flexWrap: 'wrap' }}>
      {ordered.map((item) => <Chip key={item.id} label={`${lookup.get(item.asset_id)?.name ?? ''} (${item.x}, ${item.y})`}
        selected={active?.id === item.id} onPress={() => setSelected(item.id)} />)}
    </Row>
    {active ? <Row style={{ flexWrap: 'wrap' }}>
      <Button compact variant="secondary" title={t('pixel.openAsset')} onPress={() => open(active.asset_id)} />
      <Button compact variant="secondary" title={t('common.remove')} onPress={() => {
        change({ ...scene, placements: scene.placements.filter((item) => item.id !== active.id) });
        setSelected('');
      }} />
    </Row> : null}
  </Card>;
}
