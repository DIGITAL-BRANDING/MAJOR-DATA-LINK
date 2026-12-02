import { afterEach, describe, expect, it, vi } from 'vitest';

const testEnv = vi.hoisted(() => ({ HUBBU_API_KEY: 'test-key', HUBBU_BASE_URL: 'https://hubbu.example' }));
vi.mock('../../config/env.js', () => ({ env: testEnv }));
vi.mock('../../lib/render-identity-slip-pdf.js', () => ({ renderPersonalInformationSlipPdf: vi.fn(async () => 'JVBERi0xLjQ=') }));

const originalFetch = globalThis.fetch;
const { hubbuService, describeShape, previewNonJson } = await import('../hubbu.service.js');

const reply = (body: unknown, status = 200, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
  vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers }));

afterEach(() => { globalThis.fetch = originalFetch; testEnv.HUBBU_BASE_URL = 'https://hubbu.example'; vi.restoreAllMocks(); });

describe('Hubbu NIN verification responses', () => {
  it('calls /nin/verify with the API key and the requested slip type', async () => {
    const fetchMock = reply({ status: 'success', data: { first_name: 'Amina', last_name: 'Usman', nin: '12345678901' }, pdf_base64: 'JVBERi0xLjQ=' });
    globalThis.fetch = fetchMock as never;
    const r = await hubbuService.verifyNin({ method: 'nin', nin: '12345678901', slip_type: 'premium' });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe('https://hubbu.example/api/v1/nin/verify');
    expect((init.headers as Record<string, string>)['X-API-KEY']).toBe('test-key');
    expect(JSON.parse(String(init.body))).toEqual({ method: 'nin', nin: '12345678901', slip_type: 'premium' });
    expect(r.ok).toBe(true);
    expect(r.pending).toBe(false);
  });

  it('recognises success when the identity data sits under an unexpected key and keys use other casing', async () => {
    // Nothing here says "success": no status, no success flag, and the identity block is nested
    // under a key we never listed. This used to be classed "unknown" and sent to manual reconciliation.
    globalThis.fetch = reply({ message: 'Done', nin_data: { FirstName: 'Amina', Surname: 'Usman', NIN: '12345678901', DateOfBirth: '1990-01-01' } }) as never;
    const r = await hubbuService.verifyNin({ method: 'nin', nin: '12345678901', slip_type: 'standard' });
    expect(r.ok).toBe(true);
    expect(r.pending).toBe(false);
    expect(r.pdfBase64).toBe('JVBERi0xLjQ=');
  });

  it('treats a numeric 2xx status as success', async () => {
    globalThis.fetch = reply({ status: 200, data: { first_name: 'Amina', last_name: 'Usman', nin: '12345678901' } }) as never;
    const r = await hubbuService.verifyNin({ method: 'nin', nin: '12345678901', slip_type: 'regular' });
    expect(r.ok).toBe(true);
  });

  it('finds the PDF when the provider names it differently', async () => {
    globalThis.fetch = reply({ status: 'success', result: { slip_base64: 'JVBERi0xLjQ=', first_name: 'Amina', nin: '12345678901' } }) as never;
    const r = await hubbuService.verifyNin({ method: 'nin', nin: '12345678901', slip_type: 'standard' });
    expect(r.ok).toBe(true);
    expect(r.pdfBase64).toBe('JVBERi0xLjQ=');
  });

  it('keeps genuine failures as failures (no record found)', async () => {
    globalThis.fetch = reply({ status: 'failed', message: 'No record found for this NIN' }, 404) as never;
    const r = await hubbuService.verifyNin({ method: 'nin', nin: '12345678901', slip_type: 'standard' });
    expect(r.ok).toBe(false);
    expect(r.pending).toBe(false);
    expect(r.message).toBe('No record found for this NIN');
  });

  it('a 200 response that is an HTML page is still "unknown" and logs why, without leaking anything personal', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    globalThis.fetch = reply('<html><body>502 Bad Gateway for 12345678901234</body></html>', 200, { 'content-type': 'text/html' }) as never;
    const r = await hubbuService.verifyNin({ method: 'nin', nin: '12345678901', slip_type: 'standard' });
    expect(r.ok).toBe(false);
    expect(r.pending).toBe(true);
    const line = warn.mock.calls.map((c) => String(c[0]) + String(c[1] ?? '')).find((l) => l.includes('UNCLASSIFIED'));
    expect(line).toBeDefined();
    expect(line).toContain('text/html');
    expect(line).toContain('502 Bad Gateway');
    expect(line).not.toContain('12345678901234'); // long digit runs masked
  });

  it('a JSON body nobody recognises logs its SHAPE only', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    globalThis.fetch = reply({ outcome_code: 'X7', payload: { citizen: { nick: 'SECRET-VALUE' } } }) as never;
    const r = await hubbuService.verifyNin({ method: 'nin', nin: '12345678901', slip_type: 'standard' });
    expect(r.pending).toBe(true);
    const line = warn.mock.calls.map((c) => String(c[0]) + String(c[1] ?? '')).find((l) => l.includes('UNCLASSIFIED'))!;
    expect(line).toContain('outcome_code');
    expect(line).toContain('citizen');
    expect(line).not.toContain('SECRET-VALUE');
  });
});

describe('Hubbu rejects the request before doing any work (the production 404)', () => {
  // Railway log: POST /nin/verify -> http_status 404, json_valid false, no keys. Nothing was processed or
  // charged, so it must be a clean failure (refund + next provider), not "pending, needs manual review".
  for (const status of [404, 405, 401, 403, 400, 422, 429]) {
    it(`HTTP ${status} with a non-JSON body is a definite failure, not pending`, async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      globalThis.fetch = reply('<html>Not Found</html>', status, { 'content-type': 'text/html' }) as never;
      const r = await hubbuService.verifyNin({ method: 'nin', nin: '12345678901', slip_type: 'premium' });
      expect(r.ok).toBe(false);
      expect(r.pending).toBe(false);
    });
  }

  for (const status of [500, 502, 503, 408, 409]) {
    it(`HTTP ${status} with a non-JSON body stays "outcome unknown" (it may have been processed)`, async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      globalThis.fetch = reply('upstream error', status, { 'content-type': 'text/plain' }) as never;
      const r = await hubbuService.verifyNin({ method: 'nin', nin: '12345678901', slip_type: 'premium' });
      expect(r.ok).toBe(false);
      expect(r.pending).toBe(true);
    });
  }

  it('a 404 logs the exact URL called and tells the operator what to check', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    globalThis.fetch = reply('Not Found', 404, { 'content-type': 'text/plain' }) as never;
    await hubbuService.verifyNin({ method: 'nin', nin: '12345678901', slip_type: 'premium' });
    const line = error.mock.calls.map((c) => String(c[0]) + String(c[1] ?? '')).find((l) => l.includes('ENDPOINT NOT FOUND'))!;
    expect(line).toContain('HUBBU_BASE_URL');
    expect(line).toContain('https://hubbu.example/api/v1/nin/verify');
  });
});

describe('Hubbu base URL', () => {
  it('keeps a path that is part of HUBBU_BASE_URL (it used to be silently dropped)', async () => {
    testEnv.HUBBU_BASE_URL = 'https://hubbu.example/api/v1';
    const fetchMock = reply({ status: 'success', data: { first_name: 'Amina', nin: '12345678901' }, pdf_base64: 'JVBERi0xLjQ=' });
    globalThis.fetch = fetchMock as never;
    await hubbuService.verifyNin({ method: 'nin', nin: '12345678901', slip_type: 'premium' });
    expect(String((fetchMock.mock.calls[0] as unknown as [URL])[0])).toBe('https://hubbu.example/api/v1/nin/verify');
  });
  it('a plain host (with or without a trailing slash) receives the documented /api/v1 prefix', async () => {
    for (const base of ['https://hubbu.example', 'https://hubbu.example/']) {
      testEnv.HUBBU_BASE_URL = base;
      const fetchMock = reply({ status: 'success', data: { first_name: 'A', nin: '12345678901' }, pdf_base64: 'JVBERi0xLjQ=' });
      globalThis.fetch = fetchMock as never;
      await hubbuService.verifyNin({ method: 'nin', nin: '12345678901', slip_type: 'premium' });
      expect(String((fetchMock.mock.calls[0] as unknown as [URL])[0])).toBe('https://hubbu.example/api/v1/nin/verify');
    }
  });
});

describe('diagnostic helpers', () => {
  it('describeShape returns key names and types only', () => {
    expect(describeShape({ a: 'x', b: 1, c: { d: true, e: null }, f: [{ g: 'y' }] })).toEqual({ a: 'string', b: 'number', c: { d: 'boolean', e: 'null' }, f: [{ g: 'string' }] });
  });
  it('previewNonJson collapses whitespace, masks digit runs and truncates', () => {
    expect(previewNonJson('Bad   gateway\n 123456789012')).toBe('Bad gateway #');
    expect(previewNonJson('x'.repeat(500)).length).toBe(200);
  });
});
