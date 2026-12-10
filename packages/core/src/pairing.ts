/**
 * Pairing payload shown as a QR code by the PC (`POST /api/v1/auth/pairing-code` → `qr_uri`):
 * localaistudio://pair?d=<base64url(JSON {v, name, urls, code})>
 */
export interface PairingPayload {
  v: 1;
  name: string;
  urls: string[];
  code: string;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** base64url → UTF-8 string, without relying on atob/Buffer (works in Hermes, Node and browsers). */
export function decodeBase64Url(input: string): string {
  const s = input.replace(/-/g, '+').replace(/_/g, '/');
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of s) {
    if (ch === '=') break;
    const v = B64.indexOf(ch);
    if (v < 0) throw new Error('invalid base64');
    buffer = (buffer << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return utf8Decode(bytes);
}

function utf8Decode(bytes: number[]): string {
  let out = '';
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i++]!;
    let cp: number;
    if (b < 0x80) cp = b;
    else if (b >> 5 === 0x6) cp = ((b & 0x1f) << 6) | (bytes[i++]! & 0x3f);
    else if (b >> 4 === 0xe) cp = ((b & 0x0f) << 12) | ((bytes[i++]! & 0x3f) << 6) | (bytes[i++]! & 0x3f);
    else cp = ((b & 0x07) << 18) | ((bytes[i++]! & 0x3f) << 12) | ((bytes[i++]! & 0x3f) << 6) | (bytes[i++]! & 0x3f);
    out += String.fromCodePoint(cp);
  }
  return out;
}

export function parsePairingUri(uri: string): PairingPayload | null {
  const m = /^localaistudio:\/\/pair\?d=([A-Za-z0-9_-]+={0,2})$/.exec(uri.trim());
  if (!m) return null;
  try {
    const p = JSON.parse(decodeBase64Url(m[1]!)) as Partial<PairingPayload>;
    if (p.v !== 1 || typeof p.code !== 'string' || !Array.isArray(p.urls)) return null;
    const urls = p.urls.filter((u): u is string => typeof u === 'string' && /^https?:\/\/[^\s/]+(:\d+)?$/.test(u));
    return { v: 1, name: typeof p.name === 'string' ? p.name : 'PC', urls, code: p.code };
  } catch {
    return null;
  }
}

/** "abcd-efgh", "ABCDEFGH", " ab cd ef gh " → "ABCDEFGH" (server accepts either form). */
export function normalizePairingCode(code: string): string {
  return code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

/** Accepts "192.168.1.20", "192.168.1.20:8420" or a full URL; returns an origin or null. */
export function normalizeServerUrl(input: string, defaultPort = 8420): string | null {
  let s = input.trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  const m = /^(https?):\/\/([^/\s:]+|\[[0-9a-fA-F:]+\])(?::(\d{1,5}))?\/?$/.exec(s);
  if (!m) return null;
  const scheme = m[1]!.toLowerCase();
  const port = m[3] ? Number(m[3]) : scheme === 'https' ? 443 : defaultPort;
  if (port < 1 || port > 65535) return null;
  const suffix = m[3] || scheme === 'http' ? `:${port}` : '';
  return `${scheme}://${m[2]}${suffix}`;
}
