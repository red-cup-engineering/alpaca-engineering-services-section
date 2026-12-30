import test from 'node:test';
import assert from 'node:assert/strict';
import { alpacaMarkets, comparable, panelModel } from '../../src/assist/markets.mjs';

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
  const task = { read, at, catalog: { at, periods:['2026Q3'], rows: ['ONE','TWO','THREE'].map((symbol,i) =>
    ({symbol,cik:i+1, forecast:0.1,exchange:'NYSE'})) } };
  const publicOnly = await alpacaMarkets.sample({...task,feeds:{}});
  assert.equal(publicOnly.stocks,null);
  assert.equal(stockReads,0);
  const both = await alpacaMarkets.sample({...task,feeds:{ equities:true },research:{seq:3}});
  assert.equal(both.stocks.search.stream,'stocks');
  assert.equal(both.crypto.search.stream,'crypto');
  assert.equal(both.stocks.pending.rows.length,3);
  assert.ok(both.crypto.available > 3);
  assert.equal(stockReads,1);
});

import { advanceMargins, marginReport } from '../../src/assist/margin-search.mjs';
test('prospective issuer predictions stay frozen across revisions, score once and spawn a successor', () => {
  const rows = Array.from({ length:150 },(_,cik) => ({ cik,tag:'Revenues',periodEnd:10000 }));
  const pairs = new Map(rows.map(({cik}) => [cik,{ x:[1,cik/200,(cik%11)/13,0.1],delta:0.1 }]));
  const frame = new Map(rows.map(r => [r.cik,{tag:r.tag,end:r.periodEnd+91*86400000}]));
  const groups = Array.from({length:7},(_,at) => ({ at,
    rows:rows.map(({cik}) => [pairs.get(cik).x,cik/300]) }));
  const data = { at:10,source:{seq:1},period:'CY2025Q4',pairs,frame,rows,groups };
  const prior = advanceMargins(data);
  assert.equal(prior.active.target,'CY2026Q1');
  assert.equal(marginReport(prior).active.companies,150);
  assert.equal(marginReport(prior).active.predictions,undefined);
  pairs.get(2).delta = 1;
  frame.get(3).tag = 'Changed';
  assert.deepEqual(advanceMargins({ ...data,prior,at:20 }),prior);
  const next = advanceMargins({ ...data,prior,period:'CY2026Q1',at:30 });
  assert.equal(next.history[0].outcome,'rejected');
  assert.equal(next.history[0].missing,1);
  assert.equal(next.active.parent,prior.active.id);
  assert.notEqual(next.active.model.rule.name,prior.active.model.rule.name);
  const skipped = advanceMargins({ ...data,prior,period:'CY2026Q2',at:50 });
  assert.equal(skipped.history[0].outcome,'inconclusive');
});

import { freezeIssuers,scoreIssuers,issuerReturns } from '../../src/assist/issuer-returns.mjs';
test('post-publication returns use adjusted sessions and retain missing or delisted names', async () => {
  const at = Date.parse('2026-06-01T20:00Z');
  const catalog = { rows:['A','B','C'].map((symbol,i) => ({ symbol,identity:'s'+i,observedAt:at,
    cik:i+1,filing:'filing',forecast:i === 2 ? -1 : 1 })) };
  const cohort = freezeIssuers(catalog,at);
  const rows = close => [{ t:'2026-06-02T04:00Z',o:50,c:50 },{ t:'2026-06-03T04:00Z',o:50,c:close }];
  const bars = { SPY:rows(50), A:rows(51), B:rows(100) };
  const later = at + 10*86400000;
  catalog.rows[1].identity = 'new';
  const report = await issuerReturns({ cohort },catalog,later,async url => {
    assert.equal(new URL(url).searchParams.get('adjustment'),'all');
    return { at:later,data:{ bars } };
  });
  assert.equal(report.last.status,'Incomplete');
  assert.equal(report.last.missing,2);
  assert.ok(Math.abs(report.last.excess-0.02)<1e-9);
  assert.throws(() => scoreIssuers(cohort,catalog,bars,at),/incomplete/);
  bars.A[0].t = '2026-05-01T00:00Z';
  assert.throws(() => scoreIssuers(cohort,catalog,bars,later),/invalid/);
});

import { compare, marks, settlementPrices } from '../../src/assist/settlement-prices.mjs';
test('delayed prices match by CUSIP and symbol, preserving missing results in both bounds', async () => {
  const file = rows => ['SETTLEMENT DATE|CUSIP|SYMBOL|QUANTITY (FAILS)|DESCRIPTION|PRICE',
    ...rows,'Trailer record count '+rows.length,'Trailer total quantity of shares '+rows.length].join('\n');
  const a = '123456789|A', b = '987654321|B';
  const record = (date,key,price) => date+'|'+key+'|1|test|'+price+'.00';
  const signal = marks('202610b',file([15,16,19,20,21].map(d=>record('202610'+d,a,10))
    .concat(record('20261015',b,10))));
  const result = marks('202611b',file([16,30].flatMap(d => [record('202611'+d,a,d),
    record('202611'+d,'222222222|B',d)])));
  const score = compare(signal,result);
  assert.equal(score.persistent.matched,1);
  assert.equal(score.intermittent.missing,1);
  assert.deepEqual([score.low,score.high],[0,1]);
  assert.throws(()=>compare(result,signal));
  assert.throws(()=>marks('202610a',file([record('20261015',b,10)])));
  const outage = await settlementPrices({ history:[score] },100,async()=>{ throw Error('unavailable'); });
  assert.equal(outage.status,'Unavailable at index');
  assert.deepEqual(outage.history,[score]);
});

import { accountFeed } from '../../src/assist/account-feed.mjs';
import { accountPanel } from '@red-cup-engineering/financial-brokerage-engine/account-panel';
import { openSecret,sealSecret } from '@red-cup-engineering/cryptographic-computer-data-engineering-services-section/seal';
import { randomBytes } from 'node:crypto';
import { mkdtempSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('private IEX panel collects while signed out, replays, isolates owners and refuses late publication',async t=>{
  const file = mkdtempSync(join(tmpdir(),'iex-'));
  t.after(()=>rmSync(file,{recursive:true,force:true}));
  const key = randomBytes(32).toString('base64');
  const codec = { seal:(txt,aad)=>sealSecret(txt,key,{aad}),open:(body,aad)=>openSecret(body,key,{aad}) };
  const panel = scope=>accountPanel({ file,scope,codec,adapter:accountFeed });
  let now=Date.parse('2026-06-01T15:00Z'),revoked=false,expire=false;
  const names = ['AMD','MSFT','AAPL','JPM'];
  const universe = { at:now,id:'issuer-file',panel:names.map((symbol,i)=>({symbol,cik:i+1,exchange:'Nasdaq',forecast:0.01})) };
  const iso = ms=>new Date(ms).toISOString();
  const args = { universe,clock:()=>now,current:async()=>{ if(revoked) throw Error('revoked'); },
    secret:{environment:'paper',apiKeyId:'paper-id',apiSecret:'paper-secret'},
    fetchImpl:async (url,options)=>{
      assert.equal(options.redirect,'error');
      assert.equal(options.headers['APCA-API-KEY-ID'],'paper-id');
      if (url.pathname==='/v2/clock') {
        assert.equal(url.hostname,'paper-api.alpaca.markets');
        return Response.json({is_open:true,timestamp:iso(now),next_close:iso(now+7200000)});
      }
      assert.equal(url.hostname,'data.alpaca.markets');
      assert.equal(url.searchParams.get('feed'),'iex');
      assert.equal(url.searchParams.get('symbols'),names.join(','));
      if (expire) revoked=true;
      return Response.json({quotes:Object.fromEntries(names.map(symbol=>[symbol,{t:iso(now),ap:32,bp:31,bs:10,as:20}]))});
    }};
  for (const offset of [0,300000,3900000]) {
    now=universe.at+offset;
    assert.deepEqual(await panel('a').run(args),[]);
  }
  assert.equal(panel('a').report().groups,1);
  assert.equal(panel('a').report().available,4);
  assert.equal(panel('a').verify(),3);
  assert.equal(panel('b').verify(),0);
  now+=300000;
  expire=true;
  await assert.rejects(panel('a').run(args),/revoked/);
  assert.equal(panel('a').verify(),3);
});

import { transactions,filingQueue,scoreFilings,insiderFilings } from '../../src/assist/insider-filings.mjs';
test('Form 4 captures one issuer once, checks the disclosed price and never joins a reassigned listing',async()=>{
  const at = Date.parse('2026-12-29T15:00Z');
  const row = { cik:1014739,symbol:'OPCH',tag:'Revenues',periodEnd:Date.UTC(2026,8,30),
    exchange:'Nasdaq',forecast:0.01 };
  const issuers = new Map([[row.cik,row]]);
  const date='20261228', name='master.'+date+'.idx';
  const line='1014739|Example|4|20261228|edgar/data/1014739/0001437749-26-040769.txt';
  assert.equal(filingQueue([line,line,line.replace('4|','4/A|')].join('\n'),date,issuers).length,1);
  const filing = '<ACCEPTANCE-DATETIME>20261228170821\n<ownershipDocument><documentType>4</documentType>'+
    '<issuer><issuerCik>0001014739</issuerCik><issuerTradingSymbol>OPCH</issuerTradingSymbol></issuer>'+
    '<nonDerivativeTransaction><securityTitle><value>Common Stock</value></securityTitle>'+
    '<transactionDate><value>2026-12-24</value></transactionDate><transactionCode>P</transactionCode>'+
    '<transactionShares><value>50</value></transactionShares><transactionPricePerShare><value>31.47</value></transactionPricePerShare>'+
    '<transactionAcquiredDisposedCode><value>A</value></transactionAcquiredDisposedCode></nonDerivativeTransaction></ownershipDocument>';
  assert.equal(transactions(filing,row,date)[0].price,'31.47');
  assert.deepEqual(transactions(filing.replace('>P<','>F<'),row,date),[]);
  assert.throws(()=>transactions(filing,{ ...row,cik:20 },date));
  const read = async url=>({at,id:url,data:url.endsWith('index.json') ? {directory:{item:[{name}]}} :
    Buffer.from(url.endsWith(name) ? line : filing)});
  const catalog={rows:[row],periods:['CY2026Q3']};
  const first=await insiderFilings(null,catalog,at,read);
  assert.equal(first.frozen.length,1);
  row.forecast=-0.1;
  const later=await insiderFilings(first,catalog,at+86400000,read);
  assert.equal(later.frozen[0].forecast,0.01);
  row.periodEnd=Date.UTC(2026,11,31);
  row.change=0.03;
  assert.ok(Math.abs(scoreFilings(first.frozen,issuers).purchases.mean-0.02)<1e-8);
  row.symbol='NEW';
  assert.equal(scoreFilings(first.frozen,issuers).missing,1);
});
