import { digest } from '@red-cup-engineering/financial-brokerage-engine/experiment';
import { replaySession } from '@red-cup-engineering/financial-brokerage-engine/bars';
import { rankingReport, researchHypotheses } from '@red-cup-engineering/financial-brokerage-engine/ranking';
import { exchanges } from './daily-stocks.mjs';

export const barOrigin='https://api.stocksscores.com';
const day=86400000, step=300000;
const clock=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',weekday:'short',
  hourCycle:'h23',hour:'2-digit',minute:'2-digit'});
const check=ok=>{if (!ok) throw Error('invalid-us-bars');};

// Only use the scheduled regular-session window. An early close must
// never be completed with zero-volume extended hours or fabricated bars.
export function parseBars(page,symbol) {
  const x=page.data?.['5m'];
  check(page.data?.symbol===symbol && x && Array.isArray(x.timestamp));
  const n=x.timestamp.length;
  check(n>0 && n<=2000 && ['open','high','low','close','volume'].every(k=>Array.isArray(x[k]) && x[k].length===n));
  const bars=[];
  let last=0;
  for(let i=0;i<n;i++) {
    const start=x.timestamp[i]*1000;
    check(Number.isSafeInteger(x.timestamp[i]) && start>last && start<=page.at);
    // A terminal live tick is not a five-minute candle. Never round it
    // into the grid or discard the completed session that precedes it.
    if(i===n-1 && start%step!==0) continue;
    check(start%step===0);
    last=start;
    if (start+step>page.at || start<page.at-7*day) continue;
    const parts=Object.fromEntries(clock.formatToParts(start).map(p=>[p.type,p.value]));
    const offset=Number(parts.hour)*60+Number(parts.minute)-570;
    if (['Sat','Sun'].includes(parts.weekday) || offset<0 || offset>=390) continue;
    const volume=x.volume[i];
    if (volume===0 || volume===null) continue;
    const [open,high,low,close]=['open','high','low','close'].map(k=>x[k][i]);
    check([open,high,low,close].every(p=>Number.isFinite(p) && p>0 && p<=1e6) &&
      low<=Math.min(open,close) && high>=Math.max(open,close) && Number.isSafeInteger(volume) && volume>0);
    bars.push({at:start+step,slot:offset/5,open,high,low,close,volume});
  }
  check(bars.length);
  return bars;
}

export function barChanges({id,symbol,bars}) {
  return bars.slice(1).flatMap((r,i)=>r.slot===bars[i].slot+1 && r.at===bars[i].at+step ?
    [{session:'regular',source:id,key:symbol,at:r.at,bps:10000*(r.close/bars[i].close-1)}]:[]);
}

// Seed the reserve once from completed public bars already in this
// journal. Use the recorded receipt clock and never re-request a price.
export function archivedChanges(earlierSamples,at) {
  if(!earlierSamples) return [];
  const changes=[],seen=new Set();
  for(const sample of [...earlierSamples()].reverse()) {
    for(const p of sample.pages) {
      if(p.failed || p.at>=at || !p.url.startsWith(barOrigin+'/api/analysis/technical?')) continue;
      const symbol=new URL(p.url).searchParams.get('symbol');
      if(!/^[A-Z]{1,5}$/u.test(symbol) || seen.has(symbol)) continue;
      const data=sample.decode(p);
      let bars;
      try {bars=parseBars({data,at:p.at},symbol).filter(b=>at-b.at<7*day);}
      catch {continue;}
      if(!bars.length) continue;
      seen.add(symbol);
      changes.push(...barChanges({symbol,id:p.id,bars}));
      if(changes.length>=1024) return changes.slice(0,1024);
    }
  }
  return changes;
}

export function matchedListings(catalog,daily) {
  const listings=new Map(),seen=new Set(),names=[];
  for(const r of catalog?.rows ?? []) listings.set(r.symbol,listings.has(r.symbol)?null:r);
  for (const [key] of daily?.study?.previous ?? []) {
    const [,symbol,exchange]=key.split('/'),r=listings.get(symbol);
    if (!r?.identity || r.exchange!==exchanges[exchange] || !/^[A-Z]{1,5}$/.test(symbol) || seen.has(r.cik)) continue;
    names.push({cik:r.cik,key:r.identity+'/'+key,symbol});
    seen.add(r.cik);
  }
  return names;
}

async function readWindow(read,symbol) {
  if(!/^[A-Z]{1,5}$/u.test(symbol)) throw Error('invalid-symbol');
  const page=await read(barOrigin+'/api/analysis/technical?symbol='+symbol+'&interval=5m&series=symbol&fields=ohlcv');
  return {id:page.id,received:page.at,bars:parseBars(page,symbol)};
}

export async function readBars(read,symbol,date) {
  const window=await readWindow(read,symbol);
  const bars=window.bars.filter(b=>new Date(b.at).toISOString().slice(0,10)===date);
  if(!bars.length) throw Error('missing-date');
  return {...window,bars};
}

// Reconstruct only failed requests with no later success in this exact
// sweep. Never infer membership from the current holdings or rescore a
// previously successful response. Require the start of the sweep.
export function recoverSweep(prior,earlierSamples,at) {
  if(!prior?.health || prior.health.reconciled || prior.remaining.length || prior.repair.length || !earlierSamples) return prior;
  const s=structuredClone(prior);
  s.health.reconciled=at;
  const candidates=new Map(),seen=new Set();
  let start=false,original;
  for(const sample of [...earlierSamples()].reverse()) {
    const snapshot=sample.snapshot?.().us;
    if(!snapshot || snapshot.date!==s.date) { start=true;break; }
    original=snapshot;
    for(const page of sample.pages) {
      if(!page.url.startsWith(barOrigin+'/api/analysis/technical?')) continue;
      const symbol=new URL(page.url).searchParams.get('symbol');
      if(!page.failed) seen.add(symbol);
      else if(!snapshot.health) candidates.set(symbol,sample.id);
    }
  }
  if(!start || !original?.remaining) return s;
  const unavailable=original.remaining.filter(r=>candidates.has(r.symbol)&&!seen.has(r.symbol));
  const missing=s.visited-s.accepted-s.health.exhausted;
  if(unavailable.length>missing) return s;
  s.repair=unavailable.map(item=>({...item,attempt:1,failedSample:candidates.get(item.symbol)}));
  s.health.restored=s.repair.length;
  if(s.repair.length) s.retry=at;
  return s;
}

// A sweep visits each issuer once, in fund order. Freeze the universe
// until the next trading date and never add a late name to a scored batch.
export async function usBars(prior,at,catalog,daily,read,observe) {
  if (prior?.retry>at && (daily?.latest??daily?.date)===prior.date) return prior;
  const names=matchedListings(catalog,daily);
  // Freeze the most recent known constituency. The venue calendar
  // can advance before publication of the next holdings snapshot.
  const date=daily?.latest??daily?.date;
  if(!(daily?.date<=date && at-Date.parse(daily.date)<7*day)) return {...prior,status:'Waiting for matching listings',retry:at+step};
  const fresh=names.length>=8 && at-Date.parse(date)<7*day && at>=Date.parse(date);
  if (!fresh) return {...prior,status:'Waiting for matching listings',retry:at+step};
  const s=structuredClone(prior ?? {sessions:[],sweeps:0});
  if (s.date && date<s.date) return {...s,status:'Out-of-order session',retry:at+step};
  if (date===s.date && s.remaining && !s.remaining.length && !s.repair?.length) return {...s,failed:0,retry:at+3600000};
  if (date!==s.date || !s.remaining) {
    s.repair=[];
    s.health={reconciled:at,recovered:0,exhausted:0,compared:0,divergent:0,last:[]};
    s.remaining=names;
    s.membership=daily.date;
    s.universeSource=daily.id;
    s.exclusions={};
    s.cohort=0;
    s.protocols ??= {};
    s.date=date;
    s.universe=names.length;
    s.sweeps++;
    s.visited=s.failed=s.accepted=0;
    s.pending=[];
  }
  const current=new Map(names.map(r=>[r.symbol,r.key]));
  s.repair??=[];
  const h=s.health??={recovered:0,exhausted:0,compared:0,divergent:0,last:[]};
  const closing=new Map(daily.date===date?daily.study.previous:[]);
  const retry=s.repair.splice(0,s.remaining.length?4:16);
  const freshBatch=s.remaining.splice(0,16-retry.length);
  const batch=s.status==='Paused after three consecutive request failures' && freshBatch.length ?
    freshBatch.concat(retry):retry.concat(freshBatch);
  s.checked=at;
  s.exclusions??={};
  s.failed=0;
  let failures=0;
  for(const [index,item] of batch.entries()) {
    // On a provider outage, defer unattempted names without changing
    // their order, attempt counts or admission to the frozen universe.
    if(failures>=3) {
      const deferred=batch.slice(index);
      s.repair.unshift(...deferred.filter(r=>r.attempt));
      s.remaining.unshift(...deferred.filter(r=>!r.attempt));
      break;
    }
    if(!item.attempt) s.visited++;
    if (current.get(item.symbol)!==item.key) { s.failed++; continue; }
    try {
      const sheet=await readBars(read,item.symbol,date);
      failures=0;
      const close=sheet.bars.at(-1),mark=closing.get(item.key.slice(item.key.indexOf('/')+1));
      if(close.slot===77 && mark>0) {
        h.compared++;
        const gap=Math.round(10000*(100*close.close/mark-1));
        h.last=[...h.last,{symbol:item.symbol,gap,fund:daily.id,bars:sheet.id}].slice(-12);
        if(Math.abs(gap)>300) {h.divergent++;throw Error('closing disagreement');}
      }
      if(item.attempt) h.recovered++;
      observe?.({...sheet,symbol:item.symbol});
      s.pending.push({...item,...sheet});
      s.accepted++;
    } catch(error) {
      s.failed++;
      if((item.attempt??0)<2) s.repair.push({...item,attempt:(item.attempt??0)+1});
      else h.exhausted++;
      const reason=['closing disagreement','invalid-us-bars','missing-date'].includes(error.message)?error.message:'request failed';
      failures=reason==='request failed'?failures+1:0;
      s.exclusions[reason]=(s.exclusions[reason]??0)+1;
    }
  }
  s.retry=at+4*60000;
  s.status='Collecting a cross section';
  if (s.pending.length>=12 || (!s.remaining.length && s.pending.length>=6)) {
    const panel=s.pending.splice(0);
    const key=digest([date,panel.map(x=>x.key)]);
    const end=Math.max(...panel.flatMap(x=>x.bars.map(b=>b.at)));
    const id=digest([key,panel.map(x=>x.id)]);
    const known=s.sessions.find(r=>r.key===key);
    if (!known) {
      // Each disjoint batch gets its own history. Carry the same
      // ordinal's frozen trial into the next trading session. Never
      // treat simultaneous groups from separate batches as new dates.
      const cohort=++s.cohort;
      const previous=s.protocols[cohort];
      const study=replaySession(panel,id,previous);
      await researchHypotheses(study,Math.max(...panel.map(p=>p.received)));
      s.protocols[cohort]=study;
      const count=panel.reduce((n,p)=>n+p.bars.length,0);
      const summary={id,key,cohort,date,end,count,received:Math.max(...panel.map(p=>p.received)),
        names:panel.length,groups:study.groups-(previous?.groups ?? 0),labels:study.labels-(previous?.labels ?? 0),gaps:study.gaps-(previous?.gaps ?? 0),attempts:study.attempts};
      s.sessions=[...s.sessions,summary].slice(-128);
      if (!s.latest || date>s.latest.date || summary.groups>0 || !s.latest.groups) {
        s.latest={...summary,examples:panel.slice(0,8).map(({symbol,id,bars})=>({symbol,id,count:bars.length,at:bars.at(-1).at}))};
      }
      s.status=summary.groups ? 'Historical session evaluated' : 'Insufficient aligned bars';
    } else s.status='Already evaluated';
  }
  if (!s.remaining.length) s.status=s.repair.length?'Recovering missing bars':'Sweep complete';
  if(failures>=3) s.status='Paused after three consecutive request failures';
  else if (s.failed===batch.length) s.status='No usable responses in last batch';
  return s;
}

export function usReport(s) {
  if (!s) return;
  const {latest,checked,date,universe,visited,accepted,failed,retry,status,sessions=[]}=s;
  return {source:'StocksScores · US listings · USD · five-minute OHLCV',status,date,checked,universe,membership:s.membership,exclusions:s.exclusions,
    health:s.health,queued:s.repair?.length,visited,accepted,failed,retry,latest,buffered:s.pending?.length ?? 0,sessions:sessions.length,research:rankingReport(s.protocols?.[latest?.cohort])};
}
