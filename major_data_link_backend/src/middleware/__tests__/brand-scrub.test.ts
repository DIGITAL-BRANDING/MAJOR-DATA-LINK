import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { brandScrub } from '../brand-scrub.js';
import { errorHandler, ApiError } from '../error.js';

let server: Server;
let base = '';
beforeAll(() => {
  const app = express();
  app.use('/api', brandScrub);
  app.get('/api/verification/result', (_req, res) =>
    res.json({ status: true, message: 'Techhub: verification completed', data: { company: 'DANKOSHE AGRO LTD', reference: 'IDS-1' } })
  );
  app.get('/api/transactions', (_req, res) =>
    res.json({ items: [{ description: 'NIN Verification (V2 - AbjikTech, personal)' }, { description: 'Wallet funding' }] })
  );
  app.get('/api/verification/fail', () => { throw new ApiError(422, 'FranceVerified could not verify this NIN. Your payment has been refunded.', 'X'); });
  app.get('/api/admin/providers', (_req, res) => res.json({ provider: 'Techhub balance' }));
  app.get('/api/webhooks/x', (_req, res) => res.json({ from: 'Techhub' }));
  app.use(errorHandler);
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });

const get = async (path: string) => (await fetch(base + path)).json() as Promise<any>;

describe('brandScrub', () => {
  it('hides provider names in verification results', async () => {
    const body = await get('/api/verification/result');
    expect(body.message).toBe('K-TECH: verification completed');
    expect(body.data).toEqual({ company: 'DANKOSHE AGRO LTD', reference: 'IDS-1' });
  });
  it('hides them in transaction history, including rows stored before the fix', async () => {
    const body = await get('/api/transactions');
    expect(body.items.map((i: any) => i.description)).toEqual(['NIN Verification (V2, personal)', 'Wallet funding']);
  });
  it('hides them in error messages', async () => {
    const body = await get('/api/verification/fail');
    expect(body.message).toBe('K-TECH could not verify this NIN. Your payment has been refunded.');
  });
  it('leaves admin and webhook responses alone (staff and providers need the real names)', async () => {
    expect((await get('/api/admin/providers')).provider).toBe('Techhub balance');
    expect((await get('/api/webhooks/x')).from).toBe('Techhub');
  });
});
