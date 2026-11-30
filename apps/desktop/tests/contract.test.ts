import { describe, expect, it } from 'vitest';

import { ApiError } from '@las/api-client';

import { callApi } from '../src/main/ipc';
import {
  API_METHODS, allowedExternal, seg, validApiCall, validApp, validBackend, validConn, validDrag, validMedia, validSettings,
  validUpload,
} from '../src/shared/contract';

describe('IPC validation', () => {
  it('accepts only allowlisted API methods with valid arguments', () => {
    expect(validApiCall({ method: 'models', args: [] })).toBe(true);
    expect(validApiCall({ method: 'job', args: ['7e820b9e15344d52bb5c3546246d1f7a'] })).toBe(true);
    expect(validApiCall({ method: 'logs', args: ['worker'] })).toBe(true);
    expect(validApiCall({ method: 'logs', args: ['worker', 200] })).toBe(true);
    expect(validApiCall({ method: 'createJob', args: [{ task: 'text_to_image', params: { prompt: 'x' } }, 'idem-1'] })).toBe(true);
  });

  it('never exposes credential methods', () => {
    for (const m of ['pairLocal', 'pair', 'setTokens', 'accessToken', 'mediaHeaders', 'forget', 'url', 'init', 'probe', 'constructor', '__proto__', 'toString']) {
      expect(validApiCall({ method: m, args: [] }), m).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(API_METHODS, m), m).toBe(false);
    }
  });

  it('rejects path segments that could escape the URL path', () => {
    for (const bad of ['../x', '..', '.', 'a/b', 'a%2Fb', 'a b', '', 'x'.repeat(65), 5, null]) {
      expect(seg(bad), String(bad)).toBe(false);
      expect(validApiCall({ method: 'job', args: [bad] }), String(bad)).toBe(false);
    }
  });

  it('rejects extra arguments, wrong types, non-plain bodies and huge bodies', () => {
    expect(validApiCall({ method: 'health', args: [1] })).toBe(false);
    expect(validApiCall({ method: 'logs', args: ['system'] })).toBe(false);
    expect(validApiCall({ method: 'logs', args: ['worker', 99999] })).toBe(false);
    expect(validApiCall({ method: 'downloadModel', args: ['m', 'yes'] })).toBe(false);
    expect(validApiCall({ method: 'patchSettings', args: [[1, 2]] })).toBe(false);
    expect(validApiCall({ method: 'patchSettings', args: [new Date()] })).toBe(false);
    expect(validApiCall({ method: 'createJob', args: [{ p: 'x'.repeat(70_000) }, 'k'] })).toBe(false);
    expect(validApiCall({ method: 'jobs', args: [{ status: { $ne: 1 } }] })).toBe(false);
    expect(validApiCall({ method: 'models' })).toBe(false);
    expect(validApiCall('models')).toBe(false);
  });

  it('validates uploads: image types only, size-bounded, real bytes', () => {
    const data = new Uint8Array([1, 2, 3]);
    expect(validUpload({ name: 'a.png', type: 'image/png', data })).toBe(true);
    expect(validUpload({ name: 'a.svg', type: 'image/svg+xml', data })).toBe(false);
    expect(validUpload({ name: 'a.png', type: 'image/png', data: [1, 2, 3] })).toBe(false);
    expect(validUpload({ name: 'a.png', type: 'image/png', data: new Uint8Array(0) })).toBe(false);
    expect(validUpload({ name: 'a.png', type: 'image/png', data: new Uint8Array(40 * 1024 * 1024 + 1) })).toBe(false);
  });

  it('backend actions are a fixed set with no extra fields (no paths, no args)', () => {
    expect(validBackend({ action: 'start' })).toBe(true);
    expect(validBackend({ action: 'start', args: ['-Command', 'evil'] })).toBe(false);
    expect(validBackend({ action: 'run' })).toBe(false);
    expect(validBackend({ action: 'chooseRoot', path: 'C:\\' })).toBe(false);
  });

  it('pairing needs a well-formed URL and code', () => {
    expect(validConn({ action: 'pair', url: 'http://192.168.1.20:8420', code: 'ABCD-2345' })).toBe(true);
    expect(validConn({ action: 'pair', url: 'file:///C:/x', code: 'ABCD-2345' })).toBe(false);
    expect(validConn({ action: 'pair', url: 'http://a.b/../x', code: 'ABCD-2345' })).toBe(false);
    expect(validConn({ action: 'pair', url: 'http://pc:8420', code: 'nope' })).toBe(false);
  });

  it('settings: only renderer-safe keys with valid values', () => {
    expect(validSettings({ action: 'set', patch: { language: 'ar', hardwareAcceleration: false } })).toBe(true);
    expect(validSettings({ action: 'set', patch: { backendRoot: 'C:\\Windows' } })).toBe(false);
    expect(validSettings({ action: 'set', patch: { mode: 'remote' } })).toBe(false);
    expect(validSettings({ action: 'set', patch: { port: 80 } })).toBe(false);
    expect(validSettings({ action: 'set', patch: {} })).toBe(false);
  });

  it('media, drag and external links', () => {
    expect(validMedia({ action: 'saveAs', id: 'abc' })).toBe(true);
    expect(validMedia({ action: 'saveAs', id: '../../x' })).toBe(false);
    expect(validMedia({ action: 'openFolder', path: 'C:\\' })).toBe(false);
    expect(validDrag({ id: 'abc' })).toBe(true);
    expect(validDrag({ id: 'abc', file: 'C:\\secret' })).toBe(false);
    expect(allowedExternal('https://huggingface.co/x')).toBe(true);
    expect(allowedExternal('http://huggingface.co/x')).toBe(false);
    expect(allowedExternal('https://huggingface.co.evil.com/')).toBe(false);
    expect(allowedExternal('javascript:alert(1)')).toBe(false);
    expect(validApp({ action: 'openExternal', url: 'https://evil.example.com' })).toBe(false);
  });
});

describe('callApi', () => {
  const api = {
    job: async (id: string) => ({ id }),
    health: async () => ({ status: 'ok' }),
    revoke: async () => { throw new ApiError(404, 'not_found', 'gone'); },
  };

  it('calls the method and wraps the result', async () => {
    expect(await callApi(api as never, { method: 'job', args: ['abc'] })).toEqual({ ok: true, data: { id: 'abc' } });
  });

  it('turns ApiError into a typed error result', async () => {
    expect(await callApi(api as never, { method: 'revoke', args: ['abc'] }))
      .toEqual({ ok: false, error: { status: 404, code: 'not_found', message: 'gone', details: undefined } });
  });

  it('refuses invalid calls before touching the client', async () => {
    const r = await callApi(api as never, { method: 'job', args: ['../x'] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('invalid_ipc');
  });
});
