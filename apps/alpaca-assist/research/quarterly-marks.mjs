import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { deepStrictEqual } from 'node:assert';
import sources from './holdings-sources.json' with { type: 'json' };

const series = 'S000002848', limit = 24_000_000;
function requireFact(ok, reason) { if (!ok) throw Error(reason); }

// Exact fractions preserve rank ties and the strict 0.5% hurdle.
export function decimal(text) {
  requireFact(/^-?\d+(\.\d+)?$/u.test(text),'invalid decimal');
  const [whole,part=''] = text.split('.');
  return [BigInt(whole+part),10n**BigInt(part.length)];
}
const ratio = ([a,b],[c,d]) => [a*d,b*c];
const acceptable = ([n,d]) => 2n*n > d && n < 2n*d;
function compare([a,b],[c,d]) {
  return a*d === b*c ? 0 : a*d < b*c ? -1 : 1;
}

// This reader accepts only the pinned N-PORT documents. Extract the
// scalar fields of their known disclosure format after verifying the bytes.
export function holdings(raw,source) {
  requireFact(raw.length <= limit && createHash('sha256').update(raw).digest('hex') === source.sha256,'changed source');
  const xml = new TextDecoder('utf-8',{ fatal:true }).decode(raw);
  requireFact(!/<!DOCTYPE|<!ENTITY|<!\[CDATA\[/u.test(xml),'unsupported XML');
  for (const [tag,value] of Object.entries({ submissionType:'NPORT-P',seriesId:series,repPdDate:source.period,cik:'0000036405' })) {
    const entries = [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`,'gu'))];
    requireFact(entries.length && entries.every(m => m[1] === value),'incorrect scope '+tag);
  }
  const marks = new Map(), ambiguous = new Set();
  for (const [,body] of xml.matchAll(/<invstOrSec>([\s\S]*?)<\/invstOrSec>/gu)) {
    const f = Object.fromEntries([...body.matchAll(/<(\w+)>([^<]*)<\/\1>/gu)].map(m => m.slice(1)));
    if (f.assetCat !== 'EC' || f.payoffProfile !== 'Long' || f.curCd !== 'USD' || f.units !== 'NS' ||
        f.isRestrictedSec !== 'N' || f.fairValLevel !== '1' || f.invCountry !== 'US' ||
        !/^[A-Za-z0-9]{9}$/u.test(f.cusip ?? '') || f.cusip === '000000000') continue;
    if (marks.has(f.cusip)) { ambiguous.add(f.cusip); continue; }
    const shares = decimal(f.balance), value = decimal(f.valUSD);
    if (shares[0] > 0n && value[0] > 0n) marks.set(f.cusip,ratio(value,shares));
  }
  for (const key of ambiguous) marks.delete(key);
  requireFact(marks.size >= 1000,'unexpected holdings coverage');
  return marks;
}

export function select(old,recent) {
  const ranks = [];
  for (const [key,value] of recent) if (old.has(key)) {
    const move = ratio(value,old.get(key));
    if (acceptable(move)) ranks.push({ key,move });
  }
  requireFact(ranks.length >= 10,'insufficient universe');
  ranks.sort((a,b) => compare(a.move,b.move) || (a.key < b.key ? -1 : 1));
  const keys = ranks.map(r => r.key);
  return [keys,keys.slice(-Math.floor(keys.length/10))];
}
export function score(keys,opening,closing) {
  let wins = 0, missing = 0, extreme = 0;
  for (const k of keys) {
    if (!opening.has(k) || !closing.has(k)) { missing++; continue; }
    const move = ratio(closing.get(k),opening.get(k));
    if (!acceptable(move)) extreme++;
    else if (compare(move,[201n,200n]) > 0) wins++;
  }
  const count = keys.length;
  return { count,wins,missing,extreme,lower:wins/count,upper:(wins+missing+extreme)/count };
}

function mean(values) {
  let sum = 0, correction = 0;
  for (const v of values) {
    const next = sum+v;
    correction += Math.abs(sum) >= Math.abs(v) ? (sum-next)+v : (v-next)+sum;
    sum = next;
  }
  return (sum+correction)/values.length;
}

export function evaluate(sources,panels) {
  requireFact(sources.length === panels.length && panels.length >= 4,'insufficient reports');
  const dates = sources.map(s => Date.parse(s.period));
  const accepted = sources.map(s => Date.parse(s.accepted.slice(0,10)));
  dates.forEach((d,i) => {
    const days = (d-dates[i-1])/86400000;
    requireFact(d < accepted[i] && (!i || (days >= 80 && days <= 100)),'invalid reporting clock');
  });
  const periods = [];
  for (let i=2;i<panels.length-1;i++) {
    requireFact(Math.max(accepted[i-2],accepted[i-1]) < dates[i],'lookahead');
    const [all,chosen] = select(panels[i-2],panels[i-1]);
    const outcome = keys => score(keys,panels[i],panels[i+1]);
    const universe = outcome(all), selected = outcome(chosen);
    const others = outcome(all.slice(0,-chosen.length)), complement = 1-chosen.length/all.length;
    periods.push({ start:sources[i].period,end:sources[i+1].period,signal:sources[i-1].accession,
      available:sources[i-1].accepted,universe,selected,low:complement*(selected.lower-others.upper),
      high:complement*(selected.upper-others.lower) });
  }
  return { series,hypothesis:'Prior-quarter top decile with one reporting quarter of lag',
    hurdle:0.005,sources,sizes:panels.map(p => p.size),periods,
    meanLow:mean(periods.map(p => p.low)),meanHigh:mean(periods.map(p => p.high)),
    positive:periods.filter(p => p.low > 0).length,negative:periods.filter(p => p.high < 0).length,
    orderAuthority:false };
}

async function download(accession) {
  const url = 'https://www.sec.gov/Archives/edgar/data/36405/'+accession.replaceAll('-','')+'/primary_doc.xml';
  await wait(500);
  const response = await fetch(url,{ headers:{ 'User-Agent':'561 Group ASSIST ops@561.group' },
    signal:AbortSignal.timeout(45000),redirect:'error' });
  requireFact(response.ok,'disclosure unavailable');
  const chunks = [];
  let n = 0;
  for await (const chunk of response.body) {
    n += chunk.length;
    requireFact(n <= limit,'oversize disclosure');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

if (import.meta.main) {
  const { positionals,values } = parseArgs({ allowPositionals:true,options:{ download:{type:'boolean'},write:{type:'boolean'} } });
  requireFact(positionals.length === 1,'supply a disclosure cache directory');
  const [dir] = positionals, panels = [];
  await mkdir(dir,{ recursive:true });
  for (const source of sources) {
    const file = join(dir,source.accession+'.xml');
    let raw;
    try { raw = await readFile(file); }
    catch (error) {
      if (error.code !== 'ENOENT' || !values.download) throw error;
      const bytes = await download(source.accession);
      panels.push(holdings(bytes,source));
      await writeFile(file,bytes,{ flag:'wx',mode:0o600 });
      continue;
    }
    panels.push(holdings(raw,source));
  }
  const output = evaluate(sources,panels);
  const dest = new URL('./quarterly-marks.json',import.meta.url);
  if (values.write) await writeFile(dest,JSON.stringify(output,null,2)+'\n');
  else deepStrictEqual(output,JSON.parse(await readFile(dest,'utf8')));
  const { periods,sources:manifest,...summary } = output;
  console.log(summary);
}
