import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyStocks, sessions, stockFrame } from '../src/daily-stocks.mjs';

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
