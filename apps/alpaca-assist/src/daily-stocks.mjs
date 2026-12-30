import { digest } from '@red-cup-engineering/financial-brokerage-engine/experiment';
import { historicalComparison, startRanking, rankFrame, rankingReport } from '@red-cup-engineering/financial-brokerage-engine/ranking';

export const fundOrigin='https://www.schwabassetmanagement.com';
const prefix=fundOrigin+'/sites/g/files/eyrktu361/files/product_files/SCHB/SCHB_';
const hour=3600000,day=24*hour;
const check=ok=>{ if (!ok) throw Error('invalid-stock-disclosure'); };
const dateText=at=>new Date(at).toISOString().slice(0,10);

// Use published NAV dates as the session calendar. Never fill holidays or
// a missing disclosure with yesterday's marks.
export function sessions(bytes,received) {
  const lines=bytes.toString('utf8').trim().split(/\r?\n/u);
  check(lines.shift()==='Date,Fund NAV');
  const dates=[];
  for (const line of lines) {
    if (!line.trim() || line.startsWith('"')) break;
    const match=/^(\d\d)\/(\d\d)\/(\d{4}),(\d+\.\d+)$/u.exec(line);
    check(match && Number(match[4])>0);
    const date=match[3]+'-'+match[1]+'-'+match[2];
    const at=Date.parse(date);
    check(Number.isFinite(at) && dateText(at)===date && at<=received &&
      (!dates.length || date>dates.at(-1)));
    dates.push(date);
  }
  check(dates.length>=60);
  return dates;
}

function fields(line) {
  const values=[];
  let text='',quoted=false;
  for (let i=0;i<line.length;i++) {
    const c=line[i];
    if (c==='"') {
      if (quoted && line[i+1]==='"') { text+='"'; i++; }
      else quoted=!quoted;
    } else if (!quoted && c===',') { values.push(text); text=''; }
    else text+=c;
  }
  check(!quoted);
  values.push(text);
  return values;
}

// Quantity and weight have ten decimal places. A dollar in the cash row
// is worth one USD. Only keep prices that round to the same cent at both
// ends of the reported weights' rounding intervals.
const scale=10000000000n;
function decimal(text) {
  check(/^-?\d{1,14}\.\d{10}$/u.test(text));
  return BigInt(text.replace('.',''));
}
function cents(cash,shares,weight) {
  const price=side=>{
    const n=100n*cash.amount*(2n*weight+side);
    const d=shares*(2n*cash.weight-side);
    return Number((n+d/2n)/d);
  };
  const low=price(-1n), high=price(1n);
  return low===high && low>0 && low<=100000000 ? low : null;
}

export function stockFrame(page,date) {
  const at=Date.parse(date);
  check(dateText(at)===date && at+17*hour<=page.at);
  const lines=page.data.toString('utf8').trim().split(/\r?\n/u);
  check(lines.shift()==='As-Of-Date,Symbol,Quantity,Percent of Assets,Name,BBG FIGI,Country,Currency,Exchange,Exchange (fx) Rate,Market Currency,Sector');
  let cash,total=0n;
  const securities=[];
  for (const line of lines) {
    if (!line.trim()) break;
    const row=fields(line);
    const [asOf,symbol,quantity,pct,name,figi,country,currency,exchange,fx,market]=row;
    check(row.length===12 && asOf===date);
    const weight=decimal(pct);
    total+=weight;
    if (currency!=='USD' || market!=='USD' || fx!=='1.0000000000') continue;
    if (symbol==='USD' && name==='US DOLLAR' && exchange==='OTC') {
      const amount=decimal(quantity);
      check(!cash && weight*amount>0n);
      const sign=amount<0n ? -1n : 1n;
      cash={ amount:sign*amount,weight:sign*weight };
    } else if (country==='US' && /^X(NYS|NGS|NMS|NAS|ASE|NCM)$/u.test(exchange) &&
        /^[A-Z][A-Z.]{0,5}$/u.test(symbol) && /^BBG[A-Z0-9]{9}$/u.test(figi) && weight>0n) {
      securities.push({ key:[figi,symbol,exchange].join('/'),symbol,quantity:decimal(quantity),weight });
    }
  }
  check(cash && cash.weight>1000n && total>99n*scale && total<101n*scale);
  const rows=[],seen=new Set();
  let aligned=0;
  for (const {key,symbol,quantity,weight} of securities) {
    check(quantity>0n && !seen.has(key));
    seen.add(key);
    const mark=cents(cash,quantity,weight);
    // Reject an inconsistent cash anchor even if the column shape is valid.
    if (seen.size<=250 && mark && Math.abs(100*Number(cash.amount)*Number(weight)/
        Number(cash.weight)/Number(quantity)-mark)<0.05) aligned++;
    if (mark) rows.push({ key,symbol,bid:mark,ask:mark,fee:0,feature:Math.log(Number(weight)/Number(scale)) });
  }
  check(rows.length>=1000 && aligned>=200);
  return { id:page.id,at,received:page.at,rows,omitted:securities.length-rows.length };
}

// Match a single listing and a single fund security per symbol. Both
// identities must survive the entire path. The first panel supplies only
// prior prices. Later decisions can use only information already received.
const exchanges={ XNYS:'NYSE',XASE:'NYSE American',XNGS:'Nasdaq',XNMS:'Nasdaq',XNAS:'Nasdaq',XNCM:'Nasdaq' };
function unique(map,key,value) {
  map.set(key,map.has(key) ? null : value);
}
export function issuerPanel(previous,feed,catalog,now,allowBaseline=false) {
  if (!feed.date || previous?.date===feed.date || !catalog?.rows?.length) return previous;
  const at=Date.parse(feed.date);
  const received=Math.max(now,feed.received);
  const baseline=allowBaseline && !previous && feed.date<feed.latest && feed.blocked===feed.latest &&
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
  rankFrame(study,{ at,received,id,rows,gap },3);
  return { date:feed.date,sessions:feed.sessions,id,received,matched:rows.length,...(baseline && {baseline:true}),study };
}

// Compare the new policy once against sealed public prices. Calendar
// gaps break a path. Keep averages separate from the ongoing trial.
export function archivedStocks(feed,earlierSamples) {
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
    rankFrame(study,{...frame,historical:true,gap},3);
    gap=false;
  }
  return historicalComparison(study);
}

export async function dailyStocks(previous,at,read,version=2) {
  if (previous?.next>at && (version<3 || previous.protocol===version)) return previous;
  const s=structuredClone(previous ?? { study:startRanking('daily'),sessions:0,missing:[],count:0 });
  if (version>=3) s.protocol=version;
  s.next=at+hour;
  let dates;
  try {
    const nav=await read(prefix+'NAV_History.CSV','bytes');
    dates=sessions(nav.data,nav.at);
    s.calendar=nav.id;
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
    rankFrame(s.study,frame,version);
    s.cursor=date;
    s.date=date;
    s.id=frame.id;
    s.received=frame.received;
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
  s.next=at+(version>=3 ? 1 : 4)*hour;
  return s;
}

export function stockReport(data) {
  if (!data) return;
  const { study,issuers,...feed }=data;
  return { ...feed,source:'Schwab US Broad Market ETF · published holdings',
    ...(issuers && { issuerStudy:{ ...(issuers.baseline && {baseline:true}),date:issuers.date,matched:issuers.matched,received:issuers.received,
      id:issuers.id,research:rankingReport(issuers.study) } }),
    research:rankingReport(study) };
}
