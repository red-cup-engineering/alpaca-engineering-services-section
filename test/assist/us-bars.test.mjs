import test from 'node:test';
import assert from 'node:assert/strict';
import {parseBars,usBars,usReport} from '../../src/assist/us-bars.mjs';

const date='2026-12-29', open=Date.parse(date+'T14:30Z'),at=open+86400000;
const sequence=fn=>Array.from({length:80},(_,i)=>fn(i-1));
function page(symbol) {
  return {data:{symbol,'5m':{timestamp:sequence(i=>open/1000+i*300),
    open:sequence(()=>10),high:sequence(()=>11),low:sequence(()=>9),close:sequence(i=>10+Math.sin(i)/10),
    volume:sequence(()=>1000)}},at,id:symbol};
}

test('US bars enforce symbol, exchange hours, uniqueness, receipt and OHLC bounds',()=>{
  const r=page('MSFT');
  const bars=parseBars(r,'MSFT');
  assert.equal(bars.length,78);
  assert.equal(bars[0].at,open+300000);
  assert.equal(parseBars({...r,at:open+78*300000},'MSFT').length,78);
  assert.throws(()=>parseBars(r,'WRONG'));
  const d=r.data['5m'];
  d.volume[3]=0;
  assert.equal(parseBars(r,'MSFT').length,77);
  d.high[2]=0;
  assert.throws(()=>parseBars(r,'MSFT'));
  d.high[2]=11;
  d.timestamp[7]=d.timestamp[6];
  assert.throws(()=>parseBars(r,'MSFT'));
});

test('failed sources do not abort a sweep or re-enter an earlier panel on restart',async()=>{
  const names=Array.from('ABCDEFGHIJKLMNOPQRSTUVWX');
  const catalog={rows:names.map((symbol,i)=>({symbol,cik:i+1,identity:'listing'+i,exchange:'Nasdaq'}))};
  const daily={date,study:{previous:names.map(s=>['FIGI/'+s+'/XNGS',1000])}};
  const calls=[];
  async function read(url) {
    const symbol=new URL(url).searchParams.get('symbol');
    if(calls.includes(symbol)) return page(symbol);
    calls.push(symbol);
    if (calls.length%2===0) throw Error('timeout');
    return page(symbol);
  }
  const first=await usBars(null,at,catalog,daily,read);
  assert.equal(first.pending.length,8);
  assert.equal(first.failed,8);
  assert.deepEqual(first,await usBars(first,at+1000,catalog,daily,read));
  const next=await usBars(JSON.parse(JSON.stringify(first)),at+300000,catalog,daily,read);
  assert.equal(next.latest.count,16*78);
  assert.equal(next.health.recovered,4);
  assert.equal(next.visited,24);
  assert.equal(usReport(next).research.groups,8);
  const repaired=await usBars(next,at+7200000,catalog,daily,read);
  assert.equal(repaired.sessions.length,2);
  assert.equal(repaired.health.recovered,12);
  assert.equal(repaired.health.compared,24);
  assert.equal(repaired.accepted,24);
  assert.equal(repaired.sessions[0].id,next.sessions[0].id);
  assert.equal(calls.length,24);
});

test('holdings delayed one session do not suppress newer bars or move a terminal tick onto the grid',async()=>{
  const names=Array.from('ABCDEFGHIJKL'),catalog={rows:names.map((symbol,i)=>({symbol,cik:i+1,identity:'listing'+i,exchange:'Nasdaq'}))};
  const daily={date:'2026-12-28',latest:date,id:'prior',study:{previous:names.map(s=>['FIGI/'+s+'/XNGS',100])}};
  const s=await usBars({date:daily.date,retry:at+300000,sessions:[],sweeps:0},at,catalog,daily,async url=>{
    const packet=page(new URL(url).searchParams.get('symbol'));
    packet.data['5m'].timestamp[79]++;
    return packet;
  });
  assert.equal(s.membership,daily.date);
  assert.equal(s.date,date);
  assert.equal(s.accepted,12);
  assert.equal(s.latest.count,12*78);
});

test('a completed sweep rotates freshness checks without mutating historical panels',async()=>{
  const names=Array.from('ABCDEFGHIJKL');
  const catalog={rows:names.map((symbol,i)=>({symbol,cik:i+1,identity:'listing'+i,exchange:'Nasdaq'}))};
  const daily={date,study:{previous:names.map(s=>['FIGI/'+s+'/XNGS',1000])}};
  const read=async url=>page(new URL(url).searchParams.get('symbol'));
  const sweep=await usBars(null,at,catalog,daily,read);
  const later=at+900000;
  const next=await usBars(sweep,later,catalog,daily,async url=>{
    const r=await read(url);
    r.at=later;
    if(r.data.symbol==='A') throw Error('offline');
    if(r.data.symbol==='C') {
      for(const [key,v] of Object.entries(r.data['5m'])) v.push(key==='timestamp'?later/1000-300:v[5]);
    }
    return r;
  });
  assert.equal(next.delay.timely,1);
  assert.equal(next.delay.checks[1].age,later-(open+78*300000));
  assert.deepEqual(next.sessions,sweep.sessions);
  const rotated=await usBars(JSON.parse(JSON.stringify(next)),later+300000,catalog,daily,read);
  assert.equal(rotated.delay.checks[0].symbol,'E');
  assert.equal(rotated.accepted,sweep.accepted);
});

test('three interrupted requests preserve unvisited listings and retry order across restart',async()=>{
  const names=Array.from('ABCDEFGHIJKLMNOPQRSTUVWX');
  const catalog={rows:names.map((symbol,i)=>({symbol,cik:i+1,identity:'listing'+i,exchange:'Nasdaq'}))};
  const daily={date,study:{previous:names.map(s=>['FIGI/'+s+'/XNGS',1000])}};
  const first=await usBars(null,at,catalog,daily,async()=>{throw Error('timeout');});
  assert.equal(first.failed,3);
  assert.equal(first.visited,3);
  const next=await usBars(JSON.parse(JSON.stringify(first)),at+300000,catalog,daily,async()=>{throw Error('timeout');});
  assert.deepEqual(next.repair.map(r=>r.symbol),names.slice(0,3));
  assert.deepEqual(next.remaining.map(r=>r.symbol),names.slice(3));
  assert.equal(next.visited,3);
  const recovered=await usBars(next,at+600000,catalog,daily,async url=>page(new URL(url).searchParams.get('symbol')));
  assert.equal(recovered.health.recovered,3);
  assert.equal(recovered.accepted,16);
  assert.equal(recovered.visited,16);
});
