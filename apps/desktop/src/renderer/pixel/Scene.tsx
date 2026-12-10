import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { PixelAsset, PixelPlacement } from '@las/types';

import { Button } from '../ui';
import { canvasImage, directions, id, type Direction, type Scene } from './raster';

export default function SceneEditor({ scene, assets, change, open }: {
  scene: Scene; assets: PixelAsset[]; change: (value: Scene) => void; open: (id: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [brush, setBrush] = useState('');
  const [selected, setSelected] = useState('');
  const [mode, setMode] = useState<'tile' | 'object' | 'erase' | 'move'>('tile');
  const [playing, play] = useState(false);
  const [tileX, setTileX] = useState(0);
  const [tileY, setTileY] = useState(0);
  const [direction, setDirection] = useState<Direction>('front');
  const active = scene.placements.find((p) => p.id === selected);
  const asset = assets.find((a) => a.id === brush);
  const width = scene.width * scene.grid, height = scene.height * scene.grid;
  const scale = Math.min(3, 720 / Math.max(width, height));

  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    const lookup = new Map(assets.map((a) => [a.id, a]));
    const images = new Map<string, HTMLCanvasElement>();
    const started = performance.now();
    const getFrame = (a: PixelAsset, elapsed: number) => {
      const total = a.frames.reduce((ms, f) => ms + f.duration_ms, 0);
      let remaining = a.loop ? elapsed % total : Math.min(elapsed, total - 1);
      for (const f of a.frames) {
        if (remaining < f.duration_ms) {
          const existing = images.get(f.id);
          if (existing) return existing;
          const frame = document.createElement('canvas');
          canvasImage(frame, a.width, a.height, f.layers);
          images.set(f.id, frame);
          return frame;
        }
        remaining -= f.duration_ms;
      }
      return null;
    };
    const draw = () => {
      ctx.clearRect(0, 0, width, height);
      ctx.imageSmoothingEnabled = false;
      const elapsed = playing ? performance.now() - started : 0;
      const background = scene.background_id && lookup.get(scene.background_id);
      if (background) {
        const image = getFrame(background, elapsed);
        if (image) ctx.drawImage(image, 0, 0);
      }
      const ordered = [...scene.placements].sort((a, b) => Number(a.layer === 'object') - Number(b.layer === 'object') || a.y - b.y);
      for (const placement of ordered) {
        const base = lookup.get(placement.asset_id);
        if (!base) continue;
        const master = base.master_id ?? base.id;
        const a = placement.layer === 'object' && base.kind === 'character'
          ? assets.findLast((entry) => entry.approved && entry.master_id === master && entry.direction === placement.direction
              && (playing ? entry.kind === 'animation' : entry.kind === 'view')) ?? base
          : base;
        const frame = getFrame(a, elapsed);
        if (!frame) continue;
        if (placement.layer === 'tile') {
          ctx.drawImage(frame, placement.tile_x * a.tile_width, placement.tile_y * a.tile_height,
            a.tile_width, a.tile_height, placement.x, placement.y, scene.grid, scene.grid);
        } else {
          ctx.drawImage(frame, placement.x - a.pivot.x, placement.y - a.pivot.y);
        }
      }
      if (active) {
        ctx.strokeStyle = '#ff7a45';
        ctx.strokeRect(active.x - 1, active.y - 1, 3, 3);
      }
    };
    draw();
    if (!playing) return;
    const timer = window.setInterval(draw, 30);
    return () => window.clearInterval(timer);
  }, [scene, assets, playing, width, height, active]);

  function place(event: MouseEvent<HTMLCanvasElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = Math.floor((event.clientX - rect.left) * width / rect.width);
    const y = Math.floor((event.clientY - rect.top) * height / rect.height);
    const tile = { x: Math.floor(x / scene.grid) * scene.grid, y: Math.floor(y / scene.grid) * scene.grid };
    if (mode === 'move' && active) {
      const point = active.layer === 'tile' ? tile : { x, y };
      change({ ...scene, placements: scene.placements.map((p) => p.id === active.id ? { ...p, ...point } : p) });
      return;
    }
    if (mode === 'erase') {
      change({ ...scene, placements: scene.placements.filter((p) => p.layer !== 'tile' || p.x !== tile.x || p.y !== tile.y) });
      return;
    }
    if (!asset || mode === 'move' || (mode === 'tile' && asset.kind !== 'tileset')) return;
    if (mode === 'tile' && ((tileX + 1) * asset.tile_width > asset.width || (tileY + 1) * asset.tile_height > asset.height)) return;
    const placement: PixelPlacement = {
      id: id(), asset_id: asset.id, ...(mode === 'tile' ? tile : { x, y }),
      layer: mode, tile_x: tileX, tile_y: tileY, direction,
    };
    const retained = mode === 'tile' ? scene.placements.filter((p) => p.layer !== 'tile' || p.x !== tile.x || p.y !== tile.y)
      : scene.placements;
    change({ ...scene, placements: [...retained, placement] });
    setSelected(placement.id);
  }

  return <section className="card pixel-scene">
    <h2>Test scene</h2>
    <div className="pixel-controls">
      {(['width', 'height', 'grid'] as const).map((field) => <label key={field}>{field === 'grid' ? 'Tile size' : field}
        <input aria-label={`Scene ${field}`} type="number" min={1} max={64} key={scene[field]} defaultValue={scene[field]}
          onBlur={(e) => { if (e.target.validity.valid && e.target.value) change({ ...scene, [field]: e.target.valueAsNumber }); }} />
      </label>)}
      <label>Background <select value={scene.background_id ?? ''} onChange={(e) =>
        change({ ...scene, background_id: e.target.value || null })}>
        <option value="">None</option>{assets.filter((a) => a.kind === 'background').map((a) =>
          <option key={a.id} value={a.id}>{a.name}</option>)}
      </select></label>
      <label>Brush asset <select aria-label="Brush asset" value={brush} onChange={(e) => setBrush(e.target.value)}>
        <option value="">Choose asset</option>{assets.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select></label>
      {(['tile', 'object', 'erase', 'move'] as const).map((value) => <Button key={value} small
        variant={mode === value ? 'primary' : undefined} onClick={() => setMode(value)}>{value}</Button>)}
      <label>Tile column <input type="number" min={0} max={1023} value={tileX}
        onChange={(e) => { if (e.target.validity.valid && e.target.value) setTileX(e.target.valueAsNumber); }} /></label>
      <label>Tile row <input type="number" min={0} max={1023} value={tileY}
        onChange={(e) => { if (e.target.validity.valid && e.target.value) setTileY(e.target.valueAsNumber); }} /></label>
      <Button small onClick={() => play(!playing)}>{playing ? 'Pause scene' : 'Play scene'}</Button>
    </div>
    <div className="pixel-viewport"><canvas ref={canvas} className="pixel-checker pixel-image" width={width} height={height}
      style={{ width: width * scale, height: height * scale }} onClick={place} aria-label="Scene canvas" /></div>
    <div className="pixel-controls">
      <label>Placed item <select value={selected} onChange={(e) => setSelected(e.target.value)}>
        <option value="">Choose placement</option>
        {scene.placements.map((p) => <option key={p.id} value={p.id}>
          {assets.find((a) => a.id === p.asset_id)?.name} · {p.x}, {p.y}
        </option>)}
      </select></label>
      <label>Facing <select aria-label="Facing" value={active?.direction ?? direction} onChange={(e) => {
        const facing = directions.find((d) => d === e.target.value);
        if (!facing) return;
        setDirection(facing);
        if (active) change({ ...scene, placements: scene.placements.map((p) => p.id === active.id ? { ...p, direction: facing } : p) });
      }}>{directions.map((d) => <option key={d}>{d}</option>)}</select></label>
      <Button small disabled={!active} onClick={() => {
        if (active) { change({ ...scene, placements: scene.placements.filter((p) => p.id !== active.id) }); setSelected(''); }
      }}>Remove placement</Button>
      <Button small disabled={!active} onClick={() => { if (active) open(active.asset_id); }}>Open placed asset</Button>
    </div>
  </section>;
}
