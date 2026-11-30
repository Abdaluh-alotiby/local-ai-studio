import { normalize, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { seg } from '../shared/contract';

/**
 * Two private URL schemes:
 *
 * - `app://bundle/…` serves the built renderer from disk (a real origin instead of file://, so the
 *   CSP's 'self' and the IPC sender check mean exactly "our bundle").
 * - `las-media://media/<id>/<thumbnail|stream|download>` and `las-media://job/<id>/preview` proxy
 *   media from the studio with the device token added here. <img> and <video> can't send an
 *   Authorization header, and the token must never appear in a URL the renderer can see.
 *   HTTP Range passes through so videos seek without downloading everything.
 */

export const APP_ORIGIN = 'app://bundle';

export const SCHEME_PRIVILEGES = [
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'las-media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
] as const;

const MEDIA_KINDS = new Set(['thumbnail', 'stream', 'download']);

/** Map a las-media URL to an API path + query, or null if it isn't one we serve. */
export function mediaApiPath(url: string): { path: string; query?: Record<string, string> } | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'las-media:') return null;
  const parts = u.pathname.split('/').filter(Boolean);
  if (u.host === 'media' && parts.length === 2 && seg(parts[0]) && MEDIA_KINDS.has(parts[1]!)) {
    return { path: `/api/v1/media/${parts[0]}/${parts[1]}` };
  }
  if (u.host === 'job' && parts.length === 2 && seg(parts[0]) && parts[1] === 'preview') {
    const t = u.searchParams.get('t');
    return { path: `/api/v1/jobs/${parts[0]}/preview`, query: t && /^\d{1,15}$/.test(t) ? { t } : undefined };
  }
  return null;
}

/** File inside `root` for an app:// URL, or null for anything that escapes it. */
export function appFilePath(root: string, url: string): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'app:' || u.host !== 'bundle') return null;
  let rel: string;
  try { rel = decodeURIComponent(u.pathname); } catch { return null; }
  if (rel.includes('\0')) return null;
  const target = resolve(root, normalize(`.${rel === '/' ? '/index.html' : rel}`));
  const r = relative(resolve(root), target);
  if (!r || r.startsWith('..') || r.split(sep).includes('..') || resolve(r) === r) return null;
  return target;
}

const PASS_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control', 'etag', 'last-modified'];

export interface MediaSource {
  url(path: string, query?: Record<string, string>): string;
  mediaHeaders(): Promise<Record<string, string>>;
}

export async function proxyMedia(req: Request, src: MediaSource, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const target = mediaApiPath(req.url);
  if (!target) return new Response('Not found', { status: 404 });
  let upstream: string;
  try { upstream = src.url(target.path, target.query); } catch { return new Response('Not connected', { status: 503 }); }
  const headers: Record<string, string> = { ...(await src.mediaHeaders().catch(() => ({}))) };
  const range = req.headers.get('range');
  if (range && /^bytes=\d*-\d*$/.test(range)) headers.Range = range;
  let res: Response;
  try {
    res = await fetchImpl(upstream, { headers });
  } catch {
    return new Response('Server unreachable', { status: 502 });
  }
  const out = new Headers();
  for (const h of PASS_HEADERS) { const v = res.headers.get(h); if (v) out.set(h, v); }
  return new Response(res.body, { status: res.status, headers: out });
}

export function fileUrl(path: string): string {
  return pathToFileURL(path).toString();
}
