import { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, View, type GestureResponderEvent } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colorBytes, colorHex, decode, drawLine, encode, flood, id, inside, newFrame, newLayer, transparent,
  type Point, type Rect } from '@las/core';
import type { PixelAsset, PixelFrame, PixelLayer } from '@las/types';

import { Button, Card, Chip, Field, Row, Stepper, SwitchRow, Text } from '@/components/ui';
import { useTheme } from '@/theme';
import { Preview } from './PixelPreview';

const tools = ['draw', 'erase', 'fill', 'sample', 'select', 'pivot'] as const;
type Tool = typeof tools[number];
export type EditTarget = { frameId: string; layerId: string; selection: Rect | null };
const hues = ['#ffffff', '#252739', '#ff7945', '#ffca69', '#78e2a0', '#60a5fa', '#b794f4', '#f377a0'];

type Stroke = { start: Point; last: Point; bytes: Uint8ClampedArray };

export function Editor({ asset, width, target, onTarget, change, onDraw }: {
  asset: PixelAsset; width: number; target: EditTarget; onTarget: (target: EditTarget) => void;
  change: (update: (current: PixelAsset) => PixelAsset) => void; onDraw: (drawing: boolean) => void;
}) {
  const { t } = useTranslation();
  const { c } = useTheme();
  const [tool, setTool] = useState<Tool>('draw');
  const [color, setColor] = useState('#ff7945');
  const [playing, play] = useState(false);
  const [compare, setCompare] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [undo, setUndo] = useState<PixelAsset[]>([]);
  const [previewIndex, setPreviewIndex] = useState(0);
  const stroke = useRef<Stroke | null>(null);
  const refresh = useRef<number | null>(null);
  const frame = asset.frames.find((item) => item.id === target.frameId) ?? asset.frames[0]!;
  const layer = frame.layers.find((item) => item.id === target.layerId) ?? frame.layers.at(-1)!;
  const index = asset.frames.indexOf(frame);
  const visibleFrame = playing ? asset.frames[previewIndex] ?? frame : frame;
  const layers = useMemo(() => draft === null ? visibleFrame.layers :
    visibleFrame.layers.map((item) => item.id === layer.id ? { ...item, rgba: draft } : item),
  [visibleFrame.layers, layer.id, draft]);
  const scale = width / Math.max(asset.width, asset.height);
  const canvasWidth = asset.width * scale;
  const canvasHeight = asset.height * scale;
  const paint = /^#[0-9a-f]{6}$/i.test(color) ? colorBytes(color) : null;
  const selection = target.selection;

  useEffect(() => {
    if (!playing) return;
    const timeout = setTimeout(() => {
      const next = previewIndex + 1;
      if (next < asset.frames.length || asset.loop) setPreviewIndex(next % asset.frames.length);
      else play(false);
    }, visibleFrame.duration_ms);
    return () => clearTimeout(timeout);
  }, [playing, previewIndex, asset.frames.length, asset.loop, visibleFrame.duration_ms]);

  useEffect(() => () => {
    if (refresh.current !== null) cancelAnimationFrame(refresh.current);
  }, []);

  function edit(update: (value: PixelAsset) => PixelAsset) {
    if (asset.approved) return;
    setUndo((items) => [...items.slice(-7), asset]);
    change(update);
  }

  function editFrame(update: (value: PixelFrame) => PixelFrame) {
    edit((current) => ({ ...current, frames: current.frames.map((item) => item.id === frame.id ? update(item) : item) }));
  }

  function editLayer(update: (value: PixelLayer) => PixelLayer) {
    editFrame((current) => ({ ...current, layers: current.layers.map((item) => item.id === layer.id ? update(item) : item) }));
  }

  function selectFrame(next: PixelFrame) {
    play(false);
    onTarget({ ...target, frameId: next.id, layerId: next.layers.at(-1)!.id });
  }

  function point(event: GestureResponderEvent): Point {
    const { locationX, locationY } = event.nativeEvent;
    return {
      x: Math.max(0, Math.min(asset.width - 1, Math.floor(locationX / scale))),
      y: Math.max(0, Math.min(asset.height - 1, Math.floor(locationY / scale))),
    };
  }

  function draw(end: Point) {
    const active = stroke.current;
    if (!active) return;
    const value = tool === 'erase' ? transparent : paint;
    if (!value) return;
    drawLine(active.last, end, (p) => {
      if (inside(p, selection)) active.bytes.set(value, (p.y * asset.width + p.x) * 4);
    });
    active.last = end;
    if (refresh.current === null) refresh.current = requestAnimationFrame(() => {
      refresh.current = null;
      if (stroke.current) setDraft(encode(stroke.current.bytes));
    });
  }

  function area(first: Point, last: Point): Rect {
    return { x: Math.min(first.x, last.x), y: Math.min(first.y, last.y),
      width: Math.abs(first.x - last.x) + 1, height: Math.abs(first.y - last.y) + 1 };
  }

  function begin(event: GestureResponderEvent) {
    const p = point(event);
    const bytes = decode(layer.rgba, asset.width, asset.height);
    if (tool === 'sample') {
      for (const visible of [...frame.layers].reverse()) {
        if (!visible.visible || !visible.rgba) continue;
        const pixels = visible.id === layer.id ? bytes : decode(visible.rgba, asset.width, asset.height);
        const offset = (p.y * asset.width + p.x) * 4;
        if (pixels[offset + 3]) { setColor(colorHex(pixels, offset)); break; }
      }
    } else if (tool === 'pivot') {
      edit((value) => ({ ...value, pivot: p }));
    } else if (tool === 'fill' && paint) {
      flood(bytes, asset.width, asset.height, p, paint, selection);
      editLayer((value) => ({ ...value, rgba: encode(bytes) }));
    } else if (tool === 'draw' || tool === 'erase' || tool === 'select') {
      onDraw(true);
      stroke.current = { start: p, last: p, bytes };
      if (tool === 'select') onTarget({ ...target, selection: area(p, p) });
      else draw(p);
    }
  }

  function move(event: GestureResponderEvent) {
    const active = stroke.current;
    if (!active) return;
    const p = point(event);
    if (tool === 'select') onTarget({ ...target, selection: area(active.start, p) });
    else draw(p);
  }

  function finish() {
    const active = stroke.current;
    stroke.current = null;
    if (refresh.current !== null) cancelAnimationFrame(refresh.current);
    refresh.current = null;
    setDraft(null);
    onDraw(false);
    if (!active || tool === 'select') return;
    const rgba = encode(active.bytes);
    if (rgba !== layer.rgba) editLayer((value) => ({ ...value, rgba }));
  }

  function addFrame(copy: boolean) {
    const next = copy ? { ...frame, id: id(), layers: frame.layers.map((item) => ({ ...item, id: id() })) } : newFrame();
    edit((value) => ({ ...value, frames: [...value.frames.slice(0, index + 1), next, ...value.frames.slice(index + 1)] }));
    selectFrame(next);
  }

  function shift(amount: number) {
    edit((value) => {
      const frames = [...value.frames];
      frames.splice(index, 1);
      frames.splice(index + amount, 0, frame);
      return { ...value, frames };
    });
  }

  function clearArea() {
    const bytes = decode(layer.rgba, asset.width, asset.height);
    const region = selection ?? { x: 0, y: 0, width: asset.width, height: asset.height };
    for (let y = region.y; y < region.y + region.height; y++) {
      bytes.fill(0, (y * asset.width + region.x) * 4, (y * asset.width + region.x + region.width) * 4);
    }
    editLayer((item) => ({ ...item, rgba: encode(bytes) }));
  }

  const adjacent = asset.frames[index + 1] ?? asset.frames[index - 1];
  return <Card style={{ gap: 12 }}>
    <Row style={{ flexWrap: 'wrap' }}>
      {tools.map((value) => <Chip key={value} label={t(`pixel.${value}`)} selected={tool === value}
        disabled={asset.approved || playing} onPress={() => setTool(value)} />)}
    </Row>
    <View accessibilityLabel={t('pixel.canvas')} testID="pixel-canvas"
      onStartShouldSetResponder={() => !asset.approved && !playing && (tool === 'sample' || tool === 'pivot' || layer.visible)}
      onResponderTerminationRequest={() => false} onResponderGrant={begin} onResponderMove={move}
      onResponderRelease={finish} onResponderTerminate={finish}
      style={{ width: canvasWidth, height: canvasHeight, alignSelf: 'center', backgroundColor: c.surfaceRaised,
        borderColor: c.border, borderWidth: 1, overflow: 'hidden' }}>
      <View pointerEvents="none" style={{ position: 'absolute', inset: 0 }}>
        <Preview width={asset.width} height={asset.height} layers={layers}
          resolution={draft === null ? Math.round(width) : Math.min(160, Math.round(width))} style={{ width: '100%', height: '100%' }} />
        {!playing && selection ? <View style={{ position: 'absolute', top: selection.y * scale, left: selection.x * scale,
          width: selection.width * scale, height: selection.height * scale, borderWidth: 1, borderColor: c.signal }} /> : null}
        {tool === 'pivot' && !playing ? <View style={{ position: 'absolute', top: (asset.pivot.y + 0.5) * scale - 4,
          left: (asset.pivot.x + 0.5) * scale - 4, width: 8, height: 8, borderRadius: 4, backgroundColor: c.accent }} /> : null}
      </View>
    </View>
    {!asset.approved ? <>
      <Row style={{ flexWrap: 'wrap' }}>
        {hues.map((hex) => <Chip key={hex} label={hex} selected={hex === color}
          onPress={() => setColor(hex)} icon={hex === color ? 'check' : undefined} />)}
      </Row>
      <Field label={t('pixel.color')} accessibilityLabel={t('pixel.color')} value={color} onChangeText={setColor}
        autoCapitalize="none" autoCorrect={false} maxLength={7} />
      <Row style={{ flexWrap: 'wrap' }}>
        <Button compact variant="secondary" title={t('pixel.undo')} disabled={playing || !undo.length} onPress={() => {
          const previous = undo.at(-1);
          if (!previous) return;
          change(() => previous);
          setUndo((items) => items.slice(0, -1));
        }} />
        <Button compact variant="secondary" title={t('pixel.clearArea')} disabled={playing} onPress={clearArea} />
        <Button compact variant="secondary" title={t('pixel.clearSelection')} disabled={!selection}
          onPress={() => onTarget({ ...target, selection: null })} />
      </Row>
    </> : null}
    <Text variant="label">{t('pixel.frames')}</Text>
    <ScrollView horizontal contentContainerStyle={{ gap: 6 }} keyboardShouldPersistTaps="handled">
      {asset.frames.map((item, i) => <Chip key={item.id} label={t('pixel.frameNumber', { n: i + 1 })}
        selected={item.id === visibleFrame.id} onPress={() => selectFrame(item)} />)}
    </ScrollView>
    <Row style={{ flexWrap: 'wrap' }}>
      <Button compact variant="secondary" title={t(playing ? 'pixel.pause' : 'pixel.play')} disabled={asset.frames.length < 2}
        onPress={() => { setPreviewIndex(index); play(!playing); }} />
      <Button compact variant="secondary" title={t('pixel.compare')} disabled={!adjacent} onPress={() => setCompare(!compare)} />
      {!asset.approved ? <>
        <Button compact variant="secondary" title={t('pixel.addFrame')} disabled={playing || asset.frames.length >= 48}
          onPress={() => addFrame(false)} />
        <Button compact variant="secondary" title={t('pixel.copyFrame')} disabled={playing || asset.frames.length >= 48}
          onPress={() => addFrame(true)} />
        <Button compact variant="secondary" title={t('pixel.moveEarlier')} disabled={playing || index === 0} onPress={() => shift(-1)} />
        <Button compact variant="secondary" title={t('pixel.moveLater')} disabled={playing || index === asset.frames.length - 1}
          onPress={() => shift(1)} />
        <Button compact variant="secondary" title={t('pixel.removeFrame')} disabled={playing || asset.frames.length < 2}
          onPress={() => {
            edit((value) => ({ ...value, frames: value.frames.filter((item) => item.id !== frame.id) }));
            if (adjacent) selectFrame(adjacent);
          }} />
      </> : null}
    </Row>
    {compare && adjacent ? <Row>
      {[frame, adjacent].map((item) => <View key={item.id} style={{ flex: 1, gap: 5 }}>
        <Text variant="caption">{t('pixel.frameNumber', { n: asset.frames.indexOf(item) + 1 })}</Text>
        <View style={{ width: '100%', aspectRatio: asset.width / asset.height, backgroundColor: c.surfaceRaised }}>
          <Preview width={asset.width} height={asset.height} layers={item.layers} resolution={120} style={{ width: '100%', height: '100%' }} />
        </View>
      </View>)}
    </Row> : null}
    {!asset.approved && !playing ? <>
      <Stepper label={t('pixel.duration')} value={frame.duration_ms} min={16} max={60000} step={20}
        onChange={(duration_ms) => editFrame((value) => ({ ...value, duration_ms }))} />
      <SwitchRow title={t('pixel.loop')} value={asset.loop} onChange={(loop) => edit((value) => ({ ...value, loop }))} />
    </> : null}
    <Text variant="label">{t('pixel.layers')}</Text>
    <Row style={{ flexWrap: 'wrap' }}>
      {[...frame.layers].reverse().map((item) => <Chip key={item.id} label={item.name} selected={layer.id === item.id}
        onPress={() => onTarget({ ...target, frameId: frame.id, layerId: item.id })} />)}
    </Row>
    {!asset.approved && !playing ? <>
      <Row style={{ flexWrap: 'wrap' }}>
        <Button compact variant="secondary" title={t('pixel.addLayer')} disabled={frame.layers.length >= 12}
          onPress={() => {
            const next = newLayer(t('pixel.layerNumber', { n: frame.layers.length + 1 }));
            editFrame((value) => ({ ...value, layers: [...value.layers, next] }));
            onTarget({ ...target, frameId: frame.id, layerId: next.id });
          }} />
        <Button compact variant="secondary" title={t('pixel.removeLayer')} disabled={frame.layers.length < 2}
          onPress={() => editFrame((value) => ({ ...value, layers: value.layers.filter((item) => item.id !== layer.id) }))} />
      </Row>
      <SwitchRow title={t('pixel.visible')} value={layer.visible} onChange={(visible) => editLayer((value) => ({ ...value, visible }))} />
    </> : null}
  </Card>;
}
