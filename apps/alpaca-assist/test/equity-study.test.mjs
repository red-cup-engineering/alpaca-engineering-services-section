import test from 'node:test';
import assert from 'node:assert/strict';
import { equityStudy as adapter } from '../src/equity-study.mjs';
import { researchTick, researchReport, verifyResearch } from '@red-cup-engineering/financial-brokerage-engine/research';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('equity study collects point-in-time news, later quotes, SPY and a prospective net label', async t => {
  const root = mkdtempSync(join(tmpdir(), 'equities-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const start = Date.parse('2026-12-28T15:04:00Z');
  let now = start, calls = 0;
  const fetchImpl = async (url, options) => {
    calls++;
    assert.equal(options.method, 'GET');
    assert.equal(options.headers['APCA-API-KEY-ID'], 'fixture');
    assert.ok(['paper-api.alpaca.markets','data.alpaca.markets'].includes(url.hostname));
    const stamp = new Date(now - 500).toISOString();
    if (url.pathname === '/v2/clock') return Response.json({ timestamp: stamp, is_open: true, next_close: '2026-12-28T21:00:00Z' });
    if (url.pathname === '/v2/stocks/snapshots') return Response.json(Object.fromEntries(['SPY', ...adapter.spec.names].map(symbol =>
      [symbol, { dailyBar: { t: '2026-12-28T05:00:00Z', o: 100, c: symbol === 'AMD' ? 96 : 100 } }])));
    if (url.pathname === '/v2/assets/AMD') return Response.json({ symbol: 'AMD', tradable: true, status: 'active', class: 'us_equity' });
    if (url.pathname === '/v1beta1/news') return Response.json({ news: [{ id: 4, created_at: stamp, updated_at: stamp, symbols: ['AMD'] }] });
    assert.equal(url.pathname, '/v2/stocks/quotes/latest');
    const quote = bp => ({ t: stamp, bp, ap: bp + 0.01, as: 2, bs: 3 });
    return Response.json({ quotes: { SPY: quote(600), AMD: quote(now - start >= 1800000 ? 100 : 96) } });
  };
  const options = { file: join(root, 'research.sqlite'), scope: 'customer', clock: () => now,
    adapter, secret: { apiKeyId: 'fixture', apiSecret: 'fixture-secret', environment: 'paper' }, fetchImpl };
  const first = await researchTick(options);
  assert.equal(first.symbol, 'AMD');
  assert.equal(first.sources, 5);
  now += 300000;
  assert.equal((await researchTick(options)).pending, 'Awaiting outcome');
  now += 1501000;
  const last = await researchTick(options);
  assert.equal(last.count, 1);
  assert.equal(last.pnl, 0);
  assert.equal(last.decision, 'Scored control observation');
  assert.equal(researchReport(options).seq, 3);
  assert.equal((await verifyResearch({ ...options, environment: 'paper' })).id, last.id);
  assert.equal(calls, 9);
});
