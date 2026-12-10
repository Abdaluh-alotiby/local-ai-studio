export const EXPAND_EDGES = ['left', 'top', 'right', 'bottom'] as const;
export type ExpandEdge = typeof EXPAND_EDGES[number];
/** Percentages of the source width or height, matching the image_expand API. */
export type ExpandSides = Readonly<Record<ExpandEdge, number>>;
export const EMPTY_EXPANSION: ExpandSides = { left: 0, top: 0, right: 0, bottom: 0 };
export const MAX_EXPAND_SIDE = 100;

export function hasExpansion(sides: ExpandSides): boolean {
  return EXPAND_EDGES.some((edge) => sides[edge] > 0);
}

function expansionSize(w: number, h: number, sides: ExpandSides) {
  return { width: w * (1 + (sides.left + sides.right) / 100), height: h * (1 + (sides.top + sides.bottom) / 100) };
}

export function expandAllowed(w: number | null | undefined, h: number | null | undefined, sides: ExpandSides): boolean {
  if (!w || !h || !hasExpansion(sides)) return false;
  const size = expansionSize(w, h, sides);
  return Math.max(size.width / size.height, size.height / size.width) <= 4;
}

export function isHorizontalEdge(edge: ExpandEdge): boolean {
  return edge === 'left' || edge === 'right';
}

export function setExpandEdge(sides: ExpandSides, edge: ExpandEdge, percent: number): ExpandSides {
  return { ...sides, [edge]: Math.max(0, Math.min(MAX_EXPAND_SIDE, Math.round(percent))) };
}

export function dragExpandEdge(sides: ExpandSides, edge: ExpandEdge, delta: number, sourceSize: number): ExpandSides {
  const sign = edge === 'left' || edge === 'top' ? -1 : 1;
  return setExpandEdge(sides, edge, sides[edge] + sign * delta * 100 / sourceSize);
}

/** Keep the source centered and at its starting scale while the expanded bounds still fit. */
export function layoutExpansion(w: number, h: number, sides: ExpandSides, stageW: number, stageH: number, inset: number) {
  const fitW = Math.max(0, stageW - inset * 2), fitH = Math.max(0, stageH - inset * 2);
  const size = expansionSize(w, h, sides);
  const scale = Math.min(fitW * 0.72 / w, fitH * 0.72 / h, fitW / size.width, fitH / size.height);
  const width = size.width * scale, height = size.height * scale;
  const source = { left: w * scale * sides.left / 100, top: h * scale * sides.top / 100, width: w * scale, height: h * scale };
  const left = Math.max(inset, Math.min((stageW - source.width) / 2 - source.left, stageW - inset - width));
  const top = Math.max(inset, Math.min((stageH - source.height) / 2 - source.top, stageH - inset - height));
  return { canvas: { left, top, width, height }, source };
}
