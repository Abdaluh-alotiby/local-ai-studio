import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  EXPAND_EDGES, MAX_EXPAND_SIDE, dragExpandEdge, isHorizontalEdge, layoutExpansion, setExpandEdge,
  type ExpandEdge, type ExpandSides,
} from '@las/core';

export function ExpandCanvas({ src, width, height, sides, onChange, disabled }: {
  src: string; width: number; height: number; sides: ExpandSides; onChange: (value: ExpandSides) => void; disabled: boolean;
}) {
  const { t } = useTranslation();
  const stage = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [active, setActive] = useState<ExpandEdge | null>(null);
  const drag = useRef<{ pointer: number; at: number; size: number; sides: ExpandSides } | null>(null);
  const { canvas, source } = layoutExpansion(width, height, sides, size.width, size.height, 30);
  const labels = {
    left: t('media.expandLeft'), right: t('media.expandRight'), top: t('media.expandUp'), bottom: t('media.expandDown'),
  };

  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  function start(edge: ExpandEdge, event: PointerEvent<HTMLButtonElement>) {
    if (disabled || event.button !== 0 || drag.current) return;
    const horizontal = isHorizontalEdge(edge);
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointer: event.pointerId, sides, at: horizontal ? event.clientX : event.clientY,
      size: horizontal ? source.width : source.height };
    setActive(edge);
  }

  function move(edge: ExpandEdge, event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId || disabled) return;
    const at = isHorizontalEdge(edge) ? event.clientX : event.clientY;
    onChange(dragExpandEdge(current.sides, edge, at - current.at, current.size));
  }

  function end(event: PointerEvent<HTMLButtonElement>) {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = null;
    setActive(null);
  }

  function key(edge: ExpandEdge, event: KeyboardEvent<HTMLButtonElement>) {
    const step = event.shiftKey ? 10 : 1;
    let next: number;
    switch (event.key) {
      case 'ArrowUp': case 'ArrowRight': next = sides[edge] + step; break;
      case 'ArrowDown': case 'ArrowLeft': next = sides[edge] - step; break;
      case 'Home': next = 0; break;
      case 'End': next = MAX_EXPAND_SIDE; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    onChange(setExpandEdge(sides, edge, next));
  }

  return <div className="expand-stage" dir="ltr" ref={stage}>
    {source.width > 0 && source.height > 0 ? <div className="expand-bounds" style={canvas}>
      <img src={src} alt={t('media.expandSource')} style={source} draggable={false} />
      {EXPAND_EDGES.map((edge) => <button type="button" key={edge} role="slider" aria-label={labels[edge]}
        aria-orientation={isHorizontalEdge(edge) ? 'horizontal' : 'vertical'} aria-valuemin={0} aria-valuemax={MAX_EXPAND_SIDE}
        aria-valuenow={sides[edge]} aria-valuetext={`${sides[edge]}%`} disabled={disabled}
        className={`expand-handle ${edge}${active === edge ? ' active' : ''}`}
        onPointerDown={(e) => start(edge, e)} onPointerMove={(e) => move(edge, e)}
        onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end} onKeyDown={(e) => key(edge, e)} />)}
    </div> : null}
  </div>;
}
