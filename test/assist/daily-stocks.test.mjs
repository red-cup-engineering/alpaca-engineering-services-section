import test from 'node:test';
import assert from 'node:assert/strict';
import { alpacaMarkets } from '../../src/assist/markets.mjs';
import { sessions,stockFrame } from '@red-cup-engineering/financial-brokerage-engine/equity-evidence';
import { archivedStocks, issuerPanel, dailyStocks } from '../../src/assist/daily-stocks.mjs';

const day=86400000;
const dates=Array.from({ length:64 },(_,i)=>new Date(Date.UTC(2026,0,i+1)).toISOString().slice(0,10));
const at=Date.parse(dates.at(-1))+day;
const calendar=Buffer.from('Date,Fund NAV\n'+dates.map(d=>d.slice(5,7)+'/'+d.slice(8)+'/2026,25.5000').join('\n'));
const holdings=date=>({ at,id:date,data:Buffer.from([
  'As-Of-Date,Symbol,Quantity,Percent of Assets,Name,BBG FIGI,Country,Currency,Exchange,Exchange (fx) Rate,Market Currency,Sector',
  date+',USD,1000000.0000000000,1.0000000000,US DOLLAR,,US,USD,OTC,1.0000000000,USD,',
  ...Array.from({ length:1000 },(_,i)=>date+',A'+String.fromCharCode(65+Math.floor(i/676),65+Math.floor(i/26)%26,65+i%26)+
    ',3000.0000000000,0.0990000000,"Example, Inc",BBG'+String(i).padStart(9,'0')+',US,USD,XNYS,1.0000000000,USD,Technology')
].join('\r\n')) });
test('a $1M cash balance at 1% implies $33 a share for 3,000 shares at 0.099%',()=>{
  const page=holdings(dates[0]);
  const row=stockFrame(page,dates[0]).rows[0];
  assert.equal(row.ask,3300);
  assert.equal(row.bid,3300);
  assert.throws(()=>stockFrame(page,dates[1]));
  assert.throws(()=>stockFrame({...page,data:Buffer.from(page.data.toString().replace('US DOLLAR','other'))},dates[0]));
  assert.throws(()=>stockFrame({...page,data:Buffer.from('<html>paused</html>')},dates[0]));
  assert.deepEqual(sessions(calendar,at),dates);
});
test('a failed download retains the last good date, and a stale calendar cannot advance the study',async()=>{
  const nav={ at,data:calendar,id:'dates' };
  const s=await dailyStocks(null,at,async url=>{
    if (url.endsWith('History.CSV')) return nav;
    if (url.endsWith(dates[0]+'.CSV')) return holdings(dates[0]);
    throw Error('offline');
  });
  assert.equal(s.sessions,1);
  assert.equal(s.blocked,dates[1]);
  assert.deepEqual(await dailyStocks(s,at+100,async()=>assert.fail()),s);
  const stale=await dailyStocks(s,at+7*day,async()=>nav);
  assert.equal(stale.status,'Stale trading calendar');
  assert.deepEqual(stale.study,s.study);
});
test('issuer research joins one timely SEC listing per security and skips backfill',()=>{
  const listing={ identity:'cik1',filing:'f',exchange:'NYSE',observedAt:at-20,forecast:0.02 };
  const rows=['A','B','C','D','E','E'].map(symbol=>({...listing,symbol}));
  rows[1].observedAt=at+1;
  rows[2].exchange='Nasdaq';
  const previous=['A','B','C','D','D','E'].map((symbol,i)=>['figi'+i+'/'+symbol+'/XNYS',1000]);
  const date=dates.at(-1);
  const feed={date,latest:date,id:'page',received:at-10,sessions:64,study:{previous}};
  const panel=issuerPanel(null,feed,{rows},at);
  assert.equal(panel.matched,1);
  assert.deepEqual(panel.study.previous,[['cik1/figi0/A/XNYS',1000]]);
  assert.equal(issuerPanel(panel,feed,{rows},at+day),panel);
  assert.equal(issuerPanel(null,{...feed,latest:'later'},{rows},at),null);
  const delayed={...feed,latest:'2026-03-06',blocked:'2026-03-06',cursor:date,
    status:'Holdings unavailable for 2026-03-06'};
  const seed=issuerPanel(null,delayed,{rows},at);
  assert.equal(seed.baseline,true);
  assert.equal(seed.study.pending,null);
  assert.equal(seed.study.labels,0);
  assert.equal(issuerPanel(seed,delayed,{rows},at+200),seed);
  assert.equal(issuerPanel(null,delayed,{rows},at+5*day),null);
  const next=new Date(at+day).toISOString().slice(0,10);
  const later=issuerPanel(panel,{...feed,sessions:66,date:next,latest:next},{rows},at+day);
  assert.equal(later.study.observations,2);
  assert.equal(later.study.pending,null);
  assert.equal(later.study.labels,0);
});
test('old catalogs require refresh and a failed calendar read schedules a retry',async()=>{
  const feed={ next:at,date:dates.at(-1),latest:dates.at(-1),sessions:64,received:at,
    study:{ previous:[['figi/A/XNYS',1000]] } };
  const catalog={margins:{},rows:[{symbol:'A',cik:123,filing:'f',forecast:0.01,exchange:'NYSE'}]};
  assert.equal(alpacaMarkets.needsDiscovery(catalog),true);
  assert.equal(issuerPanel(null,feed,catalog,at),null);
  Object.assign(catalog.rows[0],{identity:'cik123',observedAt:at});
  assert.equal(alpacaMarkets.needsDiscovery(catalog),false);
  assert.equal(issuerPanel(null,feed,catalog,at).matched,1);
  const failed=await dailyStocks(feed,at,async()=>{throw Error('offline')});
  assert.equal(failed.status,'Calendar unavailable');
  assert.equal(await dailyStocks(failed,at+1,async()=>assert.fail()),failed);
});

test('replay uses sealed calendar dates and refuses the wrong last receipt',()=>{
  const base='https://www.schwabassetmanagement.com/sites/g/files/eyrktu361/files/product_files/SCHB/SCHB_';
  const pages=[{id:'dates',at,url:base+'NAV_History.CSV'},...dates.slice(-3).map(id=>({id,at,url:base+'FundHoldings_'+id+'.CSV'}))];
  const earlier=function*(){ yield {pages,decode:p=>p.id==='dates'?calendar:holdings(p.id).data}; };
  const feed={ id:dates.at(-1),date:dates.at(-1),missing:[],calendar:'dates' };
  assert.equal(archivedStocks(feed,earlier).observations,3);
  assert.equal(archivedStocks({...feed,id:'changed'},earlier),undefined);
});
