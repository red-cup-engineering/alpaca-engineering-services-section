import { digest } from '@red-cup-engineering/financial-brokerage-engine/experiment';
import { replaySession } from '@red-cup-engineering/financial-brokerage-engine/bars';
import { rankingReport, researchHypotheses } from '@red-cup-engineering/financial-brokerage-engine/ranking';
import { exchanges } from './daily-stocks.mjs';

export const barOrigin='https://api.stocksscores.com';
const day=86400000, step=300000;
import { chartOrigin,chartWindow,parseBars,minuteWindow,supplementBars } from '@red-cup-engineering/financial-brokerage-engine/bars';
export { parseBars };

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
  return {provider:'StocksScores',id:page.id,received:page.at,bars:parseBars(page,symbol)};
}

export async function readBars(read,symbol,date,alternate=false) {
  const window=await (alternate?chartWindow:readWindow)(read,symbol);
  const bars=window.bars.filter(b=>new Date(b.at).toISOString().slice(0,10)===date);
  if(!bars.length) throw Error('missing-date');
  return {...window,bars};
}

function depthStudy() {
  return {version:1,queue:[],receipts:[],checked:0,unavailable:0,disputed:0,added:0,
    bars:0,empty:0,ready:0,full:0,retry:0};
}

function longest(bars) {
  let best=0,current=0;
  for(const [i,b] of bars.entries()) {
    current=bars[i-1]?.at===b.at-step?current+1:1;
    best=Math.max(current,best);
  }
  return best;
}

function track(d,item,id,at,bars) {
  const run=longest(bars);
  d.bars+=bars.length;
  d.ready+=Number(run>=61);
  if(run===78) d.full++;
  else d.queue.push({symbol:item.symbol,key:item.key,cik:item.cik,id,at,run});
}

// Reconstruct only for subsequent research. Preserve every issued panel,
// prediction and return, even if later evidence would have changed it.
export async function deepen(s,at,catalog,read,archive,limit=16) {
  const d=s.depth;
  if(!d?.queue.length || !archive || at<d.retry) return;
  const listings=new Map();
  for(const r of catalog.rows) listings.set(r.symbol,listings.has(r.symbol)?null:r);
  const work=d.queue.splice(0,Math.max(0,Math.min(limit,(read.remaining?.()??32)-16)));
  let errors=0;
  while(work.length) {
    const panel=[];
    for(const item of work.splice(0,16)) {
      const {symbol,key,cik,id}=item;
      const listing=listings.get(symbol),[identity,,ticker,exchange]=key.split('/');
      if(!listing || ticker!==symbol || listing.identity!==identity || listing.cik!==cik ||
          listing.exchange!==exchanges[exchange]) {d.disputed++;continue;}
      if(errors>=3) {d.queue.push(item);continue;}
      const bars=parseBars({data:archive(id),at:item.at},symbol)
        .filter(b=>new Date(b.at).toISOString().startsWith(s.date));
      let page,result;
      try {
        page=await minuteWindow(read,symbol);
        result=supplementBars(bars,page,symbol);
      } catch(error) {
        if(['minute-price-disagreement','insufficient-minute-overlap'].includes(error.message)) {d.disputed++;errors=0;continue;}
        errors++;
        if((item.attempt??0)<2) d.queue.push({...item,attempt:(item.attempt??0)+1});
        else d.unavailable++;
        continue;
      }
      errors=0;
      const run=longest(result.bars);
      d.checked++;
      d.added+=result.added;
      d.bars+=result.added;
      d.empty+=result.empty;
      d.full+=Number(run===78);
      d.ready+=Number(run>=61 && item.run<61);
      d.receipts.push({symbol,id,at:item.at,detail:page.id,received:page.at,added:result.added,empty:result.empty,run});
      panel.push({symbol,key,id:digest([id,page.id]),received:page.at,bars:result.bars});
    }
    if(panel.length>=6 && d.receipts.slice(-panel.length).some(p=>p.added)) {
      const id=digest(panel.map(p=>p.id));
      const comparison=replaySession(panel,id);
      d.latest={id,at:Math.max(...panel.map(p=>p.received)),names:panel.length,
        groups:comparison.groups,labels:comparison.labels};
    }
  }
  d.retry=at+(errors>=3?30:4)*60000;
}

// Rebuild a finished legacy sweep once. Require the original exchange
// identities and the exact count of usable histories before any retry.
// The current holdings cannot tell us who belonged to an older panel.
export function recoverSweep(prior,earlierSamples,at) {
  if(!prior?.health || prior.health.inventory?.version===2 && (prior.depth || prior.health.inventory.status!=='Verified') || prior.remaining.length || prior.repair.length || !earlierSamples) return prior;
  const s=structuredClone(prior);
  const inventory=s.health.inventory={version:2,at,status:'Incomplete journal',samples:0};
  const successes=new Map(),failures=new Map();
  let first;
  for(const sample of [...earlierSamples('stock-sweep')].reverse()) {
    const state=sample.snapshot();
    if(state?.us?.date!==s.date) {
      if(!first) return s;
      const original=first.snapshot(),frozen=original.us;
      if(!original.daily?.id || original.daily.id!==frozen.universeSource || frozen.universeSource!==s.universeSource) return s;
      const names=matchedListings(first.listing(),original.daily);
      inventory.original=first.id;
      inventory.status='Membership mismatch';
      if(names.length!==s.universe || s.visited!==names.length || names.length!==frozen.visited+frozen.remaining.length ||
        frozen.remaining.some((r,i)=>names[frozen.visited+i].key!==r.key)) return s;
      const accepted=names.filter(r=>successes.has(r.symbol));
      inventory.valid=accepted.length;
      inventory.status='Acceptance mismatch';
      if(accepted.length!==s.accepted || successes.size!==accepted.length) return s;
      s.depth=depthStudy();
      for(const item of accepted) {
        const {id,at,bars}=successes.get(item.symbol);
        track(s.depth,item,id,at,bars);
      }
      s.depth.queue.sort((a,b)=>Number(b.run<61)-Number(a.run<61)||b.run-a.run);
      s.repair=names.filter(r=>!successes.has(r.symbol)).map(r=>({...r,attempt:1,failedSample:failures.get(r.symbol)??first.id}));
      s.health.restored=s.repair.length;
      s.health.exhausted=0;
      inventory.status='Verified';
      if(s.repair.length) s.retry=at;
      return s;
    }
    inventory.samples++;
    first=sample;
    // The separate method study can fetch the same symbol. Its history
    // alone must never count as a successful sweep request.
    const study=new Set(Object.values(state.investigations?.network?.returns?.history??{}).map(h=>h.source));
    for(const page of sample.pages) {
      const url=new URL(page.url);
      const secondary=url.origin===chartOrigin && url.searchParams.get('interval')==='5m' && url.pathname.startsWith('/v8/finance/chart/') &&
        state.us.health?.inventory?.status==='Verified' && !study.has(page.id);
      if(!secondary && !page.url.startsWith(barOrigin+'/api/analysis/technical?')) continue;
      const symbol=secondary?url.pathname.split('/').pop():url.searchParams.get('symbol');
      if(successes.has(symbol)) continue;
      if(!page.failed) {
        const data=sample.decode(page);
        let bars;
        try {bars=parseBars({data,at:page.at},symbol).filter(b=>new Date(b.at).toISOString().startsWith(s.date));}
        catch { /* Malformed history remains eligible for a different source. */ }
        if(bars?.length) {successes.set(symbol,{id:page.id,at:page.at,bars});continue;}
      }
      failures.set(symbol,sample.id);
    }
  }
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
    s.depth=depthStudy();
    s.health={inventory:{version:2,at,status:'New sweep'},reconciled:at,recovered:0,exhausted:0,compared:0,divergent:0,last:[]};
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
  // Holdings select the original universe. Later inclusion in the fund
  // cannot be a precondition for observing the historical return.
  const current=new Map(names.map(r=>[r.symbol,r.key]));
  const held=new Set(daily.study.previous.map(([key])=>key.split('/')[1]));
  const directory=new Map();
  for(const r of catalog.rows) directory.set(r.symbol,directory.has(r.symbol)?null:r);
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
    const removed=!held.has(item.symbol);
    if(current.get(item.symbol)!==item.key) {
      const listing=directory.get(item.symbol);
      const [identity,,symbol,exchange]=item.key.split('/');
      if(!removed || symbol!==item.symbol || listing?.cik!==item.cik ||
        listing.identity!==identity || listing.exchange!==exchanges[exchange]) {
        s.failed++;
        s.exclusions['listing changed']=(s.exclusions['listing changed']??0)+1;
        continue;
      }
    }
    try {
      // After a missed read, try an independent transport. A failed alternate
      // never overrides a closing discrepancy or changes the original key.
      let sheet;
      if(removed || item.attempt || failures>=2) {
        try {sheet=await readBars(read,item.symbol,date,true);}
        catch {h.alternateMisses=(h.alternateMisses??0)+1;}
      }
      sheet??=await readBars(read,item.symbol,date);
      failures=0;
      const close=sheet.bars.at(-1),mark=closing.get(item.key.slice(item.key.indexOf('/')+1));
      if(close.slot===77 && mark>0) {
        h.compared++;
        const gap=Math.round(10000*(100*close.close/mark-1));
        h.last=[...h.last,{symbol:item.symbol,gap,fund:daily.id,bars:sheet.id}].slice(-12);
        if(Math.abs(gap)>300) {h.divergent++;throw Error('closing disagreement');}
      }
      if(item.attempt) h.recovered++;
      if(removed) h.departed=(h.departed??0)+1;
      if(sheet.provider==='Yahoo Finance') h.secondary=(h.secondary??0)+1;
      observe?.({...sheet,symbol:item.symbol});
      if(s.depth) track(s.depth,item,sheet.id,sheet.received,sheet.bars);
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
  const {queue,receipts,...depth}=s.depth??{};
  return {depth:queue && {...depth,queued:queue.length},source:'StocksScores and Yahoo Finance · US listings · USD · five-minute OHLCV',status,date,checked,universe,membership:s.membership,exclusions:s.exclusions,
    health:s.health,queued:s.repair?.length,visited,accepted,failed,retry,latest,buffered:s.pending?.length ?? 0,sessions:sessions.length,research:rankingReport(s.protocols?.[latest?.cohort])};
}
