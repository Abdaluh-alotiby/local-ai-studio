import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import type { PixelAsset, PixelFrame, PixelLayer } from '@las/types';

import { Button } from '../ui';
import {
  canvasImage, colorBytes, colorHex, decode, difference, drawLine, encode, flood, id, inside, newFrame, newLayer,
  transparent, type Point, type Rect,
} from './raster';

export function PixelCanvas({ width, height, layers, label }: {
  width: number; height: number; layers: PixelLayer[]; label: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => { if (ref.current) canvasImage(ref.current, width, height, layers); }, [width, height, layers]);
  return <canvas ref={ref} className="pixel-image" aria-label={label} role="img" />;
}

type Tool = 'Draw' | 'Erase' | 'Sample' | 'Select' | 'Clear area' | 'Replace colour' | 'Pivot';
const tools: Tool[] = ['Draw', 'Erase', 'Sample', 'Select', 'Clear area', 'Replace colour', 'Pivot'];
type Stroke = { bytes: Uint8ClampedArray<ArrayBuffer>; last: Point };

export default function Editor({ asset, frame, layer, selection, onSelect, onChange, onFrame, onLayer, previous, reference, palette }: {
  asset: PixelAsset; frame: PixelFrame; layer: PixelLayer; selection: Rect | null;
  onSelect: (r: Rect | null) => void; onChange: (asset: PixelAsset) => void;
  onFrame: (id: string) => void; onLayer: (id: string) => void;
  previous?: PixelFrame; reference?: PixelAsset; palette: string[];
}) {
  const [tool, setTool] = useState<Tool>('Draw');
  const [color, setColor] = useState('#ff7a45');
  const [zoom, setZoom] = useState(8);
  const [grid, setGrid] = useState(true);
  const [onion, setOnion] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [compare, setCompare] = useState<'none' | 'adjacent' | 'previous' | 'reference'>('none');
  const [draft, setDraft] = useState<string | null>(null);
  const stroke = useRef<Stroke | null>(null);
  const origin = useRef<Point | null>(null);
  const index = asset.frames.findIndex((f) => f.id === frame.id);
  const adjacent = asset.frames[index - 1] ?? (asset.loop && asset.frames.length > 1 ? asset.frames.at(-1) : undefined);
  const compared = compare === 'adjacent' ? adjacent : compare === 'previous' ? previous
    : compare === 'reference' && reference?.width === asset.width && reference.height === asset.height
      ? reference.frames[0] : undefined;
  const maxZoom = Math.max(1, Math.floor(768 / Math.max(asset.width, asset.height)));
  const scale = Math.min(zoom, maxZoom);
  const stageStyle = { width: asset.width * scale, height: asset.height * scale, '--pixel-step': `${scale}px` } as CSSProperties;
  const display = draft === null ? frame.layers : frame.layers.map((l) => l.id === layer.id ? { ...l, rgba: draft } : l);

  useEffect(() => {
    if (!playing) return;
    const next = asset.frames[index + 1] ?? (asset.loop ? asset.frames[0] : undefined);
    const timer = window.setTimeout(() => next ? onFrame(next.id) : setPlaying(false), frame.duration_ms);
    return () => window.clearTimeout(timer);
  }, [asset.frames, asset.loop, frame.duration_ms, index, onFrame, playing]);

  function updateFrame(next: PixelFrame) {
    onChange({ ...asset, frames: asset.frames.map((f) => f.id === frame.id ? next : f) });
  }

  function updateLayer(next: PixelLayer) {
    updateFrame({ ...frame, layers: frame.layers.map((l) => l.id === layer.id ? next : l) });
  }

  function point(event: PointerEvent<HTMLDivElement>): Point {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(asset.width - 1, Math.floor((event.clientX - rect.left) * asset.width / rect.width))),
      y: Math.max(0, Math.min(asset.height - 1, Math.floor((event.clientY - rect.top) * asset.height / rect.height))),
    };
  }

  function paint(state: Stroke, at: Point) {
    const ink = tool === 'Erase' ? transparent : colorBytes(color);
    drawLine(state.last, at, (pos) => {
      if (inside(pos, selection)) state.bytes.set(ink, 4 * (pos.y * asset.width + pos.x));
    });
    state.last = at;
    setDraft(encode(state.bytes));
  }

  function select(at: Point) {
    const start = origin.current;
    if (!start) return;
    onSelect({ x: Math.min(start.x, at.x), y: Math.min(start.y, at.y),
      width: Math.abs(start.x - at.x) + 1, height: Math.abs(start.y - at.y) + 1 });
  }

  function down(event: PointerEvent<HTMLDivElement>) {
    if (asset.approved || playing || event.button !== 0) return;
    const pos = point(event);
    if (tool === 'Pivot') {
      onChange({ ...asset, pivot: pos });
      return;
    }
    if (tool === 'Select') {
      origin.current = pos;
      event.currentTarget.setPointerCapture(event.pointerId);
      select(pos);
      return;
    }
    if (!layer.visible) return;
    const bytes = decode(layer.rgba, asset.width, asset.height);
    const offset = (pos.y * asset.width + pos.x) * 4;
    if (tool === 'Sample') { setColor(colorHex(bytes, offset)); return; }
    if (tool === 'Clear area') {
      flood(bytes, asset.width, asset.height, pos, transparent, selection, 16);
      updateLayer({ ...layer, rgba: encode(bytes) });
      return;
    }
    if (tool === 'Replace colour') {
      const sample = bytes.slice(offset, offset + 4);
      for (let i = 0; i < bytes.length; i += 4) {
        const pixel = i / 4;
        if (inside({ x: pixel % asset.width, y: Math.floor(pixel / asset.width) }, selection) &&
          sample.every((channel, k) => channel === bytes[i + k])) bytes.set(colorBytes(color), i);
      }
      updateLayer({ ...layer, rgba: encode(bytes) });
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    stroke.current = { bytes, last: pos };
    paint(stroke.current, pos);
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    if (stroke.current) paint(stroke.current, point(event));
    else if (origin.current) select(point(event));
  }

  function end(commit: boolean) {
    if (commit && stroke.current) updateLayer({ ...layer, rgba: encode(stroke.current.bytes) });
    stroke.current = null;
    origin.current = null;
    setDraft(null);
  }

  function moveFrame(delta: number) {
    const at = index + delta;
    if (at < 0 || at >= asset.frames.length) return;
    const frames = [...asset.frames];
    const other = frames[at];
    if (!other) return;
    frames[index] = other;
    frames[at] = frame;
    onChange({ ...asset, frames });
  }

  return <div className="pixel-editor">
    <div className="pixel-controls">
      {tools.map((item) => <Button key={item} small variant={tool === item ? 'primary' : undefined}
        disabled={asset.approved} onClick={() => setTool(item)}>{item}</Button>)}
      <label>Colour <input aria-label="Drawing colour" type="color" value={color} onChange={(e) => setColor(e.target.value)} /></label>
      {palette.map((swatch) => <button key={swatch} type="button" className="pixel-swatch"
        aria-label={`Use colour ${swatch}`} style={{ background: swatch }} onClick={() => setColor(swatch)} />)}
      <label>Zoom <input aria-label="Zoom" type="range" min={1} max={Math.max(maxZoom, 1)} value={scale}
        onChange={(e) => setZoom(e.target.valueAsNumber)} /></label>
      <label><input type="checkbox" checked={grid} onChange={(e) => setGrid(e.target.checked)} /> Grid</label>
      <label><input type="checkbox" checked={onion} onChange={(e) => setOnion(e.target.checked)} /> Onion skin</label>
      {selection && <Button small onClick={() => onSelect(null)}>Clear selection</Button>}
    </div>
    <div className="pixel-viewport">
      <div className={`pixel-canvas pixel-checker ${grid && scale >= 4 ? 'pixel-grid' : ''}`} role="img"
        aria-label="Pixel editing canvas" style={stageStyle} onPointerDown={down} onPointerMove={move}
        onPointerUp={() => end(true)} onPointerCancel={() => end(false)}>
        {onion && adjacent && <div className="pixel-onion">
          <PixelCanvas width={asset.width} height={asset.height} layers={adjacent.layers} label="Previous frame" />
        </div>}
        <PixelCanvas width={asset.width} height={asset.height} layers={display} label="Current frame" />
        <div className="pixel-pivot" title={`Pivot ${asset.pivot.x}, ${asset.pivot.y}`}
          style={{ left: asset.pivot.x * scale, top: asset.pivot.y * scale }} />
        {selection && <div className="pixel-selection" style={{ left: selection.x * scale, top: selection.y * scale,
          width: selection.width * scale, height: selection.height * scale }} />}
      </div>
    </div>
    <div className="pixel-controls" aria-label="Layers">
      {frame.layers.map((l) => <Button key={l.id} small variant={l.id === layer.id ? 'primary' : undefined}
        onClick={() => onLayer(l.id)}>{l.name}{l.visible ? '' : ' (hidden)'}</Button>)}
      <Button small disabled={asset.approved || frame.layers.length >= 12}
        onClick={() => { const next = newLayer(`Layer ${frame.layers.length + 1}`); updateFrame({ ...frame, layers: [...frame.layers, next] }); onLayer(next.id); }}>
        Add layer
      </Button>
      <Button small disabled={asset.approved} onClick={() => updateLayer({ ...layer, visible: !layer.visible })}>
        {layer.visible ? 'Hide layer' : 'Show layer'}
      </Button>
      <Button small disabled={asset.approved || frame.layers.length <= 1} onClick={() =>
        updateFrame({ ...frame, layers: frame.layers.filter((l) => l.id !== layer.id) })}>Remove layer</Button>
    </div>
    <div className="pixel-controls">
      <Button small onClick={() => setPlaying(!playing)}>{playing ? 'Pause' : 'Play'}</Button>
      <Button small disabled={index <= 0} onClick={() => { const left = asset.frames[index - 1]; if (left) onFrame(left.id); }}>Previous frame</Button>
      <Button small disabled={index + 1 >= asset.frames.length}
        onClick={() => { const next = asset.frames[index + 1]; if (next) onFrame(next.id); }}>Next frame</Button>
      <label>Duration (ms) <input aria-label="Frame duration in milliseconds" type="number" min={16} max={60000}
        key={frame.id} defaultValue={frame.duration_ms} disabled={asset.approved}
        onBlur={(e) => { if (e.target.validity.valid && e.target.value) updateFrame({ ...frame, duration_ms: e.target.valueAsNumber }); }} /></label>
      <label><input type="checkbox" checked={asset.loop} disabled={asset.approved}
        onChange={(e) => onChange({ ...asset, loop: e.target.checked })} /> Loop</label>
      <Button small disabled={asset.approved || asset.frames.length >= 48} onClick={() => {
        const next = newFrame(frame.layers.map((l) => ({ ...l, id: id() })));
        onChange({ ...asset, frames: [...asset.frames.slice(0, index + 1), next, ...asset.frames.slice(index + 1)] });
        onFrame(next.id);
      }}>Insert copy</Button>
      <Button small disabled={asset.approved || asset.frames.length <= 1} onClick={() =>
        onChange({ ...asset, frames: asset.frames.filter((f) => f.id !== frame.id) })}>Delete frame</Button>
      <Button small disabled={asset.approved || index <= 0} onClick={() => moveFrame(-1)}>Move earlier</Button>
      <Button small disabled={asset.approved || index + 1 >= asset.frames.length} onClick={() => moveFrame(1)}>Move later</Button>
    </div>
    <div className="pixel-timeline" role="group" aria-label="Animation frames">
      {asset.frames.map((f, i) => <button type="button" key={f.id} aria-pressed={f.id === frame.id}
        aria-label={`Frame ${i + 1}, ${f.duration_ms} milliseconds`} onClick={() => onFrame(f.id)}>
        <PixelCanvas width={asset.width} height={asset.height} layers={f.layers} label={`Frame ${i + 1} preview`} />
        <span>{i + 1} · {f.duration_ms} ms</span>
      </button>)}
    </div>
    <label>Compare <select aria-label="Compare frames" value={compare} onChange={(e) => {
      const value = e.target.value;
      if (value === 'none' || value === 'adjacent' || value === 'previous' || value === 'reference') setCompare(value);
    }}><option value="none">Off</option><option value="adjacent">Adjacent frame</option>
      <option value="previous">Previous version</option><option value="reference">Approved reference</option></select></label>
    {compare !== 'none' && (compared ? <div className="pixel-comparison">
      <figure><PixelCanvas width={asset.width} height={asset.height} layers={compared.layers} label="Reference frame" />
        <figcaption>Reference</figcaption></figure>
      <figure><PixelCanvas width={asset.width} height={asset.height} layers={frame.layers} label="Current frame" />
        <figcaption>Current</figcaption></figure>
      <figure><PixelCanvas width={asset.width} height={asset.height}
        layers={[difference(compared, frame, asset.width, asset.height)]} label="Changed pixels" />
        <figcaption>Changed pixels</figcaption></figure>
    </div> : <p className="muted">No matching frame to compare.</p>)}
  </div>;
}
