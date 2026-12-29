import test from 'node:test';
import assert from 'node:assert/strict';
import { alpacaMarkets, comparable, panelModel } from '../src/markets.mjs';

test('margins require comparable calendar periods and a consistent sales definition', () => {
  const current = { end: Date.UTC(2026,5,30), days: 91, op: 4000000, sales: 20000000, tag: 'Revenues' };
  const prior = { ...current,end: Date.UTC(2025,5,30),op: 1000000 };
  assert.equal(comparable(current,prior).eligible,true);
  assert.equal(comparable({ ...current,sales: 5000 },prior).eligible,false);
  assert.equal(comparable(current,{...prior, tag:'NetSales'}),null);
  assert.equal(comparable(current,{...prior, days:65}),null);
});

test('later issuer outcomes change the score without changing fitted coefficients', () => {
  const frames = Array.from({length:12}, (_,t) => new Map(Array.from({length:40}, (_,i) => [i,{
    end: Date.UTC(2023,t*3,1), days:90, sales:20000000, tag:'Revenues', op:100000*i + t*20000 }])));
  const periods = frames.map((_,i) => String(i));
  const before = panelModel(frames,periods);
  for (const row of frames.at(-1).values()) row.op = -10000000;
  const after = panelModel(frames,periods);
  assert.deepEqual(before.beta,after.beta);
  assert.notEqual(before.evaluation.at(-1).mse,after.evaluation.at(-1).mse);
});

test('deployment feed is optional, stocks and public crypto never share portfolio state', async () => {
  const at = Date.parse('2026-12-29T15:15Z');
  let stockReads = 0;
  const read = async url => {
    const u = new URL(url);
    if (u.pathname.startsWith('/v2/stocks')) stockReads++;
    return { at, data: { quotes: Object.fromEntries(u.searchParams.get('symbols').split(',').map(symbol =>
      [symbol, { bp: 100, ap: 101, bs: 200, as: 200, t:new Date(at).toISOString() }])) } };
  };
  const task = { read, at, catalog: { at, rows: ['ONE','TWO','THREE'].map((symbol,i) =>
    ({symbol,cik:i+1, forecast:0.1,exchange:'NYSE'})) } };
  const publicOnly = await alpacaMarkets.sample({...task,feeds:{}});
  assert.equal(publicOnly.stocks,null);
  assert.equal(stockReads,0);
  const both = await alpacaMarkets.sample({...task,feeds:{ equities:true }});
  assert.equal(both.stocks.pending.rows.length,3);
  assert.ok(both.crypto.available > 3);
  assert.equal(stockReads,1);
});
