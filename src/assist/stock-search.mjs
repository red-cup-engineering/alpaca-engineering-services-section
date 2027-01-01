import { marketFrame, seek } from '@red-cup-engineering/financial-brokerage-engine/portfolio';
import { unit } from '@red-cup-engineering/financial-brokerage-engine/experiment';
import { chartOrigin } from '@red-cup-engineering/financial-brokerage-engine/bars';
import { barOrigin, matchedListings, parseBars } from './us-bars.mjs';
import { getQuote, regularWindow } from './issuer-pricing.mjs';

// Only the historical screen uses traded closes. The roster is fixed
// before screening. Live entries and exits require a fresh two-sided book.
export function stockHistory(earlierSamples,roster,at) {
  const wanted=new Map(roster.map(r=>[r.symbol,r])),frames=new Map();
  for(const sample of [...earlierSamples('stock-sweep')].reverse()) {
    if(!wanted.size) break;
    for(const p of sample.pages) {
      if(p.failed || p.at>=at || at-p.at>7*86400000) continue;
      const symbol=p.url.startsWith(barOrigin+'/api/analysis/technical?')?new URL(p.url).searchParams.get('symbol'):
        p.url.startsWith(chartOrigin+'/v8/finance/chart/') && p.url.includes('?interval=5m&')?new URL(p.url).pathname.split('/').pop():null;
      const r=wanted.get(symbol);
      if(!r) continue;
      let bars;
      const data=sample.decode(p);
      try {bars=parseBars({data,at:p.at},symbol);} catch {continue;}
      for(const b of bars) {
        if(at-b.at>7*86400000) continue;
        const price=Math.round(b.close*unit);
        if(!frames.has(b.at)) frames.set(b.at,[]);
        frames.get(b.at).push({symbol,rule:r.key,group:r.cik,source:p.id,time:b.at,
          ask:price,bid:price,buySize:1,sellSize:1,fee:Math.ceil(price/400)});
      }
      wanted.delete(symbol);
    }
  }
  return [...frames].filter(([,rows])=>rows.length>=4).sort(([a],[b])=>a-b).slice(-84)
    .map(([time,rows])=>marketFrame(time,rows,true));
}

export async function stockSearch(prior,at,catalog,daily,read,earlierSamples) {
  if(!earlierSamples || (!regularWindow(at) && prior?.active && !prior.pending)) return prior;
  const listings=matchedListings(catalog,daily);
  const roster=prior?.active?prior.roster:listings.slice(0,16);
  const rows=[];
  let received=at;
  if(regularWindow(at)) {
    for(const r of roster) {
      if(!listings.some(v=>v.key===r.key) || read.remaining?.()<20) continue;
      let q;
      try {q=await getQuote(read,r.symbol,r.key);} catch {continue;}
      if(!q?.quoted) continue;
      received=Math.max(received,q.at);
      rows.push({...q,symbol:r.symbol,group:r.cik,time:q.traded,fee:Math.ceil(q.ask/400)});
    }
  }
  const next=await seek(prior,'stocks',marketFrame(received,rows),()=>stockHistory(earlierSamples,roster,at));
  if(!next.active && !regularWindow(at)) next.retry=at+3600000;
  next.roster=roster;
  return next;
}
