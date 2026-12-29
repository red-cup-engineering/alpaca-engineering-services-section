import { crc32, inflateRawSync } from 'node:zlib';

const directory = 'https://www.sec.gov/data-research/sec-markets-data/fails-deliver-data';
const origin = 'https://www.sec.gov/files/data/fails-deliver-data/';
const hour = 3600000;
function check(value) { if (!value) throw Error('invalid-settlement-data'); }

// SEC publishes one text member per release. Never extract an archive to disk.
export function unpack(bytes,period) {
  const u16 = i => bytes.readUInt16LE(i), u32 = i => bytes.readUInt32LE(i);
  const end = bytes.length-22, central = u32(end+16);
  check(u32(end) === 0x06054b50 && u16(end+10) === 1 && u32(central) === 0x02014b50 &&
    u32(central+42) === 0 && u32(0) === 0x04034b50 && u16(8) === 8 && !(u16(6)&1));
  check(bytes.toString('ascii',30,30+u16(26)).toLowerCase() === 'cnsfails'+period+'.txt');
  const start = 30+u16(26)+u16(28), stop = start+u32(central+20);
  check(stop <= central);
  const content = inflateRawSync(bytes.subarray(start,stop),{ maxOutputLength:16*1024*1024 });
  check(content.length === u32(central+24) && crc32(content) === u32(central+16));
  return content.toString('latin1');
}

// Price is the SEC file's prior-session reference, in unadjusted USD cents.
// No entry is inferred on days when a security does not appear in the file.
export function marks(period,text) {
  const lines = text.trim().split(/\r?\n/);
  check(lines.shift().trim() === 'SETTLEMENT DATE|CUSIP|SYMBOL|QUANTITY (FAILS)|DESCRIPTION|PRICE');
  const shares = Number(lines.pop().match(/^Trailer total quantity of shares\s+(\d+)/)?.[1]);
  const count = Number(lines.pop().match(/^Trailer record count\s+(\d+)/)?.[1]);
  check(count === lines.length && count > 0);
  const panel = new Map();
  let first, last, total=0, priced=0;
  for (const line of lines) {
    const [date,cusip,symbol,n,,price] = line.split('|');
    check(/^\d{8}$/u.test(date) && date.slice(0,6) === period.slice(0,6) &&
      (Number(date.slice(6)) < 15 ? 'a':'b') === period[6] && /^\d+$/u.test(n));
    total += Number(n);
    if (!first || date < first) first = date;
    if (!last || date > last) last = date;
    if (!/^[A-Z0-9]{9}$/u.test(cusip) || !/^[A-Z]{1,5}$/u.test(symbol) ||
        !/^\d+\.\d{2}$/u.test(price)) continue;
    const cents = Number(price.replace('.',''));
    if (!Number.isSafeInteger(cents) || cents <= 0) continue;
    const key = cusip+'/'+symbol;
    const row = panel.get(key) ?? { days:0 };
    if (!row.start || date < row.start) Object.assign(row,{ start:date,open:cents });
    if (!row.end || date > row.end) Object.assign(row,{ end:date,close:cents });
    row.days++;
    panel.set(key,row);
    priced++;
  }
  check(shares === total && priced > 0);
  return { period,first,last,priced,count,panel };
}

export function compare(signal,outcome) {
  check(signal.last < outcome.first);
  const pools = { persistent:[],intermittent:[] };
  for (const [key,row] of signal.panel) {
    if (row.close < 500) continue;
    const mark = outcome.panel.get(key);
    const pool = row.days >= 5 ? pools.persistent : pools.intermittent;
    const ratio = mark && mark.start === outcome.first && mark.end === outcome.last ?
      mark.close/mark.open : null;
    pool.push(ratio >= 0.5 && ratio <= 2 ? ratio-1-0.002 : null);
  }
  function score(values) {
    const observed = values.filter(v => v !== null);
    const hits = observed.filter(v => v > 0).length;
    const missing = values.length-observed.length;
    check(values.length);
    return { n:values.length,matched:observed.length,missing,
      mean:observed.length ? observed.reduce((a,b)=>a+b,0)/observed.length : null,
      low:hits/values.length,high:(hits+missing)/values.length };
  }
  const a = score(pools.persistent), b = score(pools.intermittent);
  return { signal:signal.period,outcome:outcome.period,persistent:a,intermittent:b,
    low:a.low-b.high,high:a.high-b.low };
}

export async function settlementPrices(previous,at,read) {
  if (at < previous?.retryAt) return previous;
  let step = 'index';
  try {
    const listing = await read(directory,'bytes');
    const periods = [...new Set([...listing.data.toString().matchAll(/\/cnsfails(\d{6}[ab])\.zip/gu)].map(m=>m[1]))]
      .sort().reverse().slice(0,6);
    check(periods.length === 6);
    if (periods[0] === previous?.period && at-previous.received < 7*24*hour)
      return { ...previous,retryAt:at+12*hour,status:'Current release' };
    const releases = [], history = [], pending = [];
    for (const period of periods.reverse()) {
      step = period;
      const source = await read(origin+'cnsfails'+period+'.zip','bytes');
      const { panel,...stats } = marks(period,unpack(source.data,period));
      releases.push({ ...stats,id:source.id,received:source.at,securities:panel.size });
      // Skip two full releases between signal and measurements. Backfilled
      // vintages remain historical diagnostics even with this publication lag.
      if (pending.length === 3) history.push(compare(pending.shift(),{ ...stats,panel }));
      pending.push({ ...stats,panel });
    }
    const last = releases.at(-1);
    return { status:'Current release',period:last.period,received:last.received,retryAt:at+12*hour,
      releases,history,priced:releases.reduce((n,r)=>n+r.priced,0),
      verdict:history.every(r => r.low>0) ? 'Review for replication' :
        history.every(r => r.high<0) ? 'Reject persistence' : 'Inconclusive under missing outcomes' };
  } catch {
    return { ...previous,status:'Unavailable at '+step,retryAt:at+hour };
  }
}
