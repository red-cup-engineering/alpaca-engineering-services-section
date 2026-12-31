import { digest } from '@red-cup-engineering/financial-brokerage-engine/experiment';
import { historicalComparison, startRanking, rankFrame, rankingReport } from '@red-cup-engineering/financial-brokerage-engine/ranking';

import { prefix,sessions,stockFrame } from '@red-cup-engineering/financial-brokerage-engine/equity-evidence';
const hour=3600000,day=24*hour;
// Match a single listing and a single fund security per symbol. Both
// identities must survive the entire path. The first panel supplies only
// prior prices. Later decisions can use only information already received.
export const exchanges={ XNYS:'NYSE',XASE:'NYSE American',XNGS:'Nasdaq',XNMS:'Nasdaq',XNAS:'Nasdaq',XNCM:'Nasdaq' };
function unique(map,key,value) {
  map.set(key,map.has(key) ? null : value);
}
export function issuerPanel(previous,feed,catalog,now) {
  if (!feed.date || previous?.date===feed.date || !catalog?.rows?.length) return previous;
  const at=Date.parse(feed.date);
  const received=Math.max(now,feed.received);
  const baseline=!previous && feed.date<feed.latest && feed.blocked===feed.latest &&
    feed.cursor===feed.date && feed.status==='Holdings unavailable for '+feed.latest;
  if (received-at>4*day || (!baseline && (feed.date!==feed.latest || feed.blocked))) return previous;
  const listings=new Map(),marks=new Map();
  for (const r of catalog.rows) unique(listings,r.symbol,r);
  for (const [key,bid] of feed.study.previous) {
    const [,symbol,exchange]=key.split('/');
    unique(marks,symbol,{key,bid,exchange});
  }
  const rows=[],sources=[];
  for (const [symbol,mark] of marks) {
    const r=listings.get(symbol);
    if (!mark || !r?.identity || !r.filing || !Number.isFinite(r.forecast) ||
        !(r.observedAt<=received && received-r.observedAt<=48*hour) ||
        exchanges[mark.exchange]!==r.exchange) continue;
    const key=r.identity+'/'+mark.key;
    rows.push({ symbol,key,ask:mark.bid,bid:mark.bid,fee:0,feature:r.forecast });
    sources.push([key,r.filing,r.observedAt,r.forecast,r.trial ?? null]);
  }
  // A legacy catalog must refresh before this date can be committed.
  if (!rows.length) return previous;
  const id=digest([feed.id,sources]);
  const study=previous ? structuredClone(previous.study) : startRanking('issuers');
  // Never assign today's filings to a sequence of backfilled sessions.
  const gap=Boolean(previous && previous.sessions+1!==feed.sessions);
  rankFrame(study,{ at,received,id,rows,gap });
  return { date:feed.date,sessions:feed.sessions,id,received,matched:rows.length,...(baseline && {baseline:true}),study };
}

// Compare the new policy once against sealed public prices. Calendar
// gaps break a path. Keep averages separate from the ongoing trial.
export function archivedStocks(feed,earlierSamples,consume) {
  const pages=new Map();
  let dates;
  for (const {pages:batch,decode} of earlierSamples(true)) {
    for (const page of batch) {
      if (page.failed || !page.url.startsWith(prefix)) continue;
      if (page.id===feed.calendar) dates=sessions(decode(page),page.at);
      const date=/FundHoldings_(\d{4}-\d\d-\d\d)\.CSV$/u.exec(page.url)?.[1];
      if (date && date<=feed.date && !feed.missing.includes(date)) pages.set(date,{page,decode});
    }
  }
  if (!dates || pages.get(feed.date)?.page.id!==feed.id) return;
  const study=startRanking('daily');
  let gap=false;
  for (const date of dates.slice(-64)) {
    const stored=pages.get(date);
    if (!stored) { gap=true; continue; }
    const {page,decode}=stored;
    const frame=stockFrame({...page,data:decode(page)},date);
    consume?.({...frame,gap});
    rankFrame(study,{...frame,historical:true,gap});
    gap=false;
  }
  return historicalComparison(study);
}

export async function dailyStocks(previous,at,read,consume) {
  if (previous?.next>at) return previous;
  const s=structuredClone(previous ?? { study:startRanking('daily'),sessions:0,missing:[],count:0 });
  s.next=at+hour;
  let dates;
  try {
    const nav=await read(prefix+'NAV_History.CSV','bytes');
    dates=sessions(nav.data,nav.at);
    s.calendar=nav.id;
    s.sessionDates=dates.slice(-10);
    s.latest=dates.at(-1);
    if (at-Date.parse(s.latest)>5*day || (s.date && s.latest<s.date))
      return { ...s,status:'Stale trading calendar' };
  } catch { return { ...s,status:'Calendar unavailable' }; }
  const requested=dates.slice(-64).filter(date=>!s.cursor || date>s.cursor);
  if (requested.length && s.date && !dates.includes(s.date)) s.gap=true;
  for (const date of requested) {
    let frame;
    try {
      const page=await read(prefix+'FundHoldings_'+date+'.CSV','bytes');
      frame=stockFrame(page,date);
    } catch {
      s.failures=s.blocked===date ? s.failures+1 : 1;
      s.blocked=date;
      // Keep the date at the front until retry. A missing historical
      // file can break the window, never roll past a missing latest file.
      if (date===s.latest || s.failures<2) {
        s.next=at+900000;
        return { ...s,status:'Holdings unavailable for '+date };
      }
      s.cursor=date;
      s.missing=[...s.missing.slice(-15),date];
      s.gap=true;
      s.failures=0;
      continue;
    }
    frame.historical=!previous?.initialized || date!==s.latest || at-Date.parse(date)>4*day;
    frame.gap=Boolean(s.gap);
    consume?.(frame);
    rankFrame(s.study,frame);
    s.cursor=date;
    s.date=date;
    s.id=frame.id;
    s.received=frame.received;
    s.sectors=frame.rows.map(r=>[r.key,r.sector]);
    s.count=frame.rows.length;
    s.omitted=frame.omitted;
    s.examples=frame.rows.slice(0,6).map(({symbol,bid})=>({symbol,cents:bid}));
    s.sessions++;
    s.failures=0;
    s.gap=false;
    s.blocked=null;
  }
  s.initialized=true;
  s.status='Awaiting next trading date';
  s.next=at+hour;
  return s;
}

export function stockReport(data) {
  if (!data) return;
  const { study,issuers,...feed }=data;
  return { ...feed,source:'Schwab US Broad Market ETF · published holdings',
    ...(issuers && { issuerStudy:{ ...(issuers.baseline && {baseline:true}),date:issuers.date,matched:issuers.matched,received:issuers.received,
      id:issuers.id,research:rankingReport(issuers.study) } }) };
}
