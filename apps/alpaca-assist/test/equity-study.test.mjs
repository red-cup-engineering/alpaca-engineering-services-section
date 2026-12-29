import test from 'node:test';
import assert from 'node:assert/strict';
import { equityStudy as adapter } from '../src/equity-study.mjs';
import { researchTick, researchReport, verifyResearch } from '@red-cup-engineering/financial-brokerage-engine/research';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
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
    if (url.hostname === 'data.sec.gov') {
      assert.equal(url.pathname, '/submissions/CIK0000002488.json');
      assert.doesNotMatch(JSON.stringify(options.headers), /APCA|fixture/);
      return Response.json({ cik: '0000002488', tickers: ['AMD'], filings: { recent: {
        form: ['8-K','8-K/A','10-Q'], items: ['5.02', '2.02,9.01', ''],
        acceptanceDateTime: [new Date(now + 1000), new Date(now - 100), new Date(now - 400000000)],
        accessionNumber: ['0000002488-26-000003','0000002488-26-000002','0000002488-26-000001'],
      } } });
    }
    assert.equal(options.headers['APCA-API-KEY-ID'], 'fixture');
    assert.ok(['paper-api.alpaca.markets','data.alpaca.markets'].includes(url.hostname));
    const stamp = new Date(now - 500).toISOString();
    if (url.pathname === '/v2/clock') return Response.json({ timestamp: stamp, is_open: true, next_close: '2026-12-28T21:00:00Z' });
    if (url.pathname === '/v2/stocks/snapshots') return Response.json(Object.fromEntries(['SPY', 'AMD', 'AAPL', 'MSFT'].map(symbol =>
      [symbol, { dailyBar: { t: '2026-12-28T05:00:00Z', o: 100, c: symbol === 'AMD' ? 96 : 100 } }])));
    if (url.pathname === '/v2/assets/AMD') return Response.json({ symbol: 'AMD', tradable: true, status: 'active', class: 'us_equity' });
    if (url.pathname === '/v1beta1/news') return Response.json({ news: [{ id: 4, created_at: stamp, updated_at: stamp, symbols: ['AMD'] }] });
    assert.equal(url.pathname, '/v2/stocks/quotes/latest');
    const quote = bp => ({ t: stamp, bp, ap: bp + 0.01, as: 2, bs: 3 });
    return Response.json({ quotes: { SPY: quote(600), AMD: quote(now - start >= 1800000 ? 100 : 96) } });
  };
  const options = { file: join(root, 'research.sqlite'), scope: 'customer', clock: () => now,
    universe: { at: start, id: 'a'.repeat(64), selection: ['AMD','AAPL','MSFT'].map((symbol,i) =>
      ({ symbol, cik: 2488 + i, forecast: 0.05 })) },
    adapter, secret: { apiKeyId: 'fixture', apiSecret: 'fixture-secret', environment: 'paper' }, fetchImpl };
  const first = await researchTick(options);
  assert.equal(first.symbol, 'AMD');
  assert.equal(first.sources, 6);
  const db = new DatabaseSync(options.file);
  const frame = JSON.parse(db.prepare('SELECT record FROM events').get().record).frame;
  db.close();
  assert.equal(frame.issuer.latest.accession, '0000002488-26-000002');
  assert.equal(frame.issuer.window.length, 1);
  assert.deepEqual(frame.x.slice(-3), [1, 1, 0.05]);
  now += 300000;
  assert.equal((await researchTick(options)).pending, 'Awaiting outcome');
  now += 1501000;
  const last = await researchTick(options);
  assert.equal(last.count, 1);
  assert.equal(last.pnl, 0);
  assert.equal(last.decision, 'Scored control observation');
  assert.equal(researchReport(options).seq, 3);
  assert.equal((await verifyResearch({ ...options, environment: 'paper' })).id, last.id);
  assert.equal(calls, 10);
});

import { paperOrders } from '../src/paper-orders.mjs';
test('paper execution sends a fixed one-share FOK, looks up the client ID and blocks live credentials', async () => {
  const secret = { environment: 'paper', apiKeyId: 'fixture', apiSecret: 'fixture-secret' };
  const snapshot = { environment: 'paper', account: 'test' };
  const calls = [];
  const fetchImpl = async (url, options) => {
    const u = new URL(url);
    calls.push(u.pathname);
    assert.equal(options.redirect, 'error');
    assert.equal(u.hostname, u.pathname.includes('quotes') ? 'data.alpaca.markets' : 'paper-api.alpaca.markets');
    if (options.method === 'POST') {
      assert.deepEqual(JSON.parse(options.body), { client_order_id: 'fixture', qty: '1', symbol: 'AMD', type: 'limit',
        limit_price: '95.25', side: 'buy', time_in_force: 'fok' });
      return Response.json({ id: 'one' });
    }
    return Response.json({
      '/v2/account': { id: 'test', status: 'ACTIVE', currency: 'USD', trading_blocked: false, account_blocked: false,
        cash: '500.00', buying_power: '900.00' },
      '/v2/positions': [], '/v2/orders': [], '/v2/clock': { is_open: true },
      '/v2/stocks/quotes/latest': { quotes: { AMD: { t: '2026-12-28T15:00:00Z', ap: 95.25, bp: 95.23, as: 5, bs: 5 } } },
      '/v2/orders:by_client_order_id': { id: 'one', client_order_id: 'fixture', qty: '1', type: 'limit', filled_qty: '1',
        symbol: 'AMD', side: 'buy', status: 'filled', filled_avg_price: '95.24' },
    }[u.pathname]);
  };
  assert.throws(() => paperOrders({ secret: { ...secret, environment: 'live' }, snapshot }));
  const port = paperOrders({ secret, snapshot, current: async () => {}, fetchImpl });
  const order = { symbol: 'AMD', request: 'fixture', rule: 'AMD:2488:' + 'a'.repeat(64), status: 'entry-unknown', limit: 95250000 };
  assert.equal((await port.preflight(order, 'buy')).cash, 500000000);
  await port.submit(order);
  assert.equal((await port.lookup(order)).price, 95240000);
  assert.equal(calls.length, 7);
});
