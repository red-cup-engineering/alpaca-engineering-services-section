import { digest } from '@red-cup-engineering/financial-brokerage-engine/experiment';
import { pricingOrigin,quote,tradeTime,easternParts,regularWindow } from './issuer-pricing.mjs';
import { matchedListings } from './us-bars.mjs';

const minute=60000,day=86400000;
const requireData=ok=>{if(!ok) throw Error('invalid-stock-chart');};

export const volumeOrigin='https://cdn.finra.org';

// FINRA reports transactions at its facilities. This is a separate daily
// measurement, never consolidated intraday volume or short interest.
export function reportedVolume(page,date) {
  const lines=page.data.toString('utf8').trim().split(/\r?\n/u);
  requireData(lines.shift()==='Date|Symbol|ShortVolume|ShortExemptVolume|TotalVolume|Market');
  const n=Number(lines.pop());
  requireData(lines.length===n && n>0 && n<=100000 && Date.parse(date)<page.at);
  const volumes=new Map();
  for(const line of lines) {
    const [stamp,symbol,short,exempt,total,market]=line.split('|');
    requireData(stamp===date.replaceAll('-','') && symbol && market &&
      [short,exempt,total].every(v=>/^\d{1,14}(?:\.\d{1,6})?$/u.test(v)) &&
      Number(short)<=Number(total) && Number(exempt)<=Number(total) && !volumes.has(symbol));
    volumes.set(symbol,Number(total));
  }
  return volumes;
}

async function dailyVolume(previous,date,at,names,read) {
  if(previous?.date===date && (previous.source || previous.retry>at)) return previous;
  if(!/^\d{4}-\d{2}-\d{2}$/u.test(date) || Date.parse(date)+day>at || at-Date.parse(date)>7*day) return;
  try {
    const page=await read(volumeOrigin+'/equity/regsho/daily/CNMSshvol'+date.replaceAll('-','')+'.txt','bytes');
    const volumes=reportedVolume(page,date);
    const matched=names.filter(r=>volumes.has(r.symbol)).map(r=>[r.key,volumes.get(r.symbol)]);
    requireData(matched.length);
    return {date,source:page.id,received:page.at,matched};
  } catch {return {date,retry:at+60*minute};}
}

export function stockReportWithVolume(lab) {
  if(!lab) return;
  const {volume,...stream}=lab;
  if(!volume) return stream;
  const {matched=[],...meta}=volume;
  const lookup=new Map(matched);
  return {...stream,volume:{...meta,count:matched.length},
    checks:stream.checks.map(r=>({...r,reportedShares:lookup.get(r.key)}))};
}

// The chart's x encodes the Eastern wall clock in UTC fields. Check the
// accompanying printed clock before translating to an actual instant.
// A point is a last-sale price observation, never OHLCV or executable depth.
export function minutePrices(page,symbol) {
  const data=page.data?.data,rows=data?.chart;
  requireData(data?.symbol===symbol && page.data.status?.rCode===200 &&
    Array.isArray(rows) && rows.length>0 && rows.length<=2000);
  const stamped=tradeTime(data.timeAsOf);
  requireData(stamped<=page.at && page.at-stamped<=6*minute);
  const parts=easternParts(stamped);
  const midnight=Date.UTC(+parts.year,+parts.month-1,+parts.day);
  const offset=stamped-midnight-(+parts.hour*60+Number(parts.minute))*minute;
  requireData([240,300].includes(offset/minute));
  const prices=[];
  let last=0;
  for(const {x,y,z} of rows) {
    requireData(Number.isSafeInteger(x) && x%minute===0 && x>last);
    last=x;
    const slot=(x-midnight)/minute;
    if(slot<570 || slot>=960 || x+offset+minute>page.at) continue;
    const h=Math.floor(slot/60);
    const clock=(h%12||12)+':'+String(slot%60).padStart(2,'0')+(h>=12?' PM':' AM')+' ET';
    requireData(z?.dateTime===clock && Number.isFinite(y) && y>0 && y<=1e6 &&
      Number(z.value)===y && x+offset<=stamped);
    prices.push({at:x+offset+minute,price:y});
  }
  requireData(prices.length && regularWindow(prices[0].at-minute));
  return prices;
}

function score(lab,panels,at) {
  const t=lab.pending;
  if(!t || at<t.end) return;
  const outcomes=[];
  for(const row of t.rows) {
    const panel=panels.find(p=>p.key===row.key);
    const start=panel?.prices.find(r=>r.at===t.start);
    const end=panel?.prices.find(r=>r.at===t.end);
    if(start && end) outcomes.push({symbol:row.symbol,source:panel.source,received:panel.received,
      from:start.price,to:end.price,bps:10000*(end.price/start.price-1)});
  }
  if(outcomes.length!==t.rows.length && at-t.end<12*minute) return;
  const result={...t,at,observed:outcomes.length,outcomes};
  if(outcomes.length===t.rows.length) {
    const avg=outcomes.reduce((n,r)=>n+r.bps,0)/outcomes.length;
    const error=sign=>outcomes.reduce((total,r,i)=>total+(r.bps-avg-sign*t.rows[i].forecast)**2,0)/outcomes.length;
    result.loss={continuation:error(1),reversal:error(-1),unchanged:error(0)};
    lab.scored++;
    for(const [k,v] of Object.entries(result.loss)) lab.loss[k]+=v;
  } else lab.missing++;
  lab.last=result;
  delete lab.pending;
}

// Freeze at most one comparison at once. Both endpoints follow the
// last input receipt, even if the chart is delayed by several minutes.
function freeze(lab,panels,at) {
  if(lab.pending) return;
  const start=(Math.floor(at/minute)+2)*minute,end=start+5*minute;
  if(!regularWindow(end)) return;
  for(let i=0;i<5;i++) {
    const through=(Math.floor(at/minute)-i)*minute;
    const rows=[];
    for(const {symbol,key,prices,received,source} of panels) {
      const a=prices.find(p=>p.at===through-5*minute),b=prices.find(p=>p.at===through);
      if(!a || !b) continue;
      rows.push({key,symbol,source,received,from:a.price,to:b.price,bps:10000*(b.price/a.price-1)});
    }
    if(rows.length<5) continue;
    const avg=rows.reduce((n,r)=>n+r.bps,0)/rows.length;
    for(const r of rows) r.forecast=r.bps-avg;
    lab.pending={id:digest([at,through,start,end,rows]),registered:at,through,start,end,rows};
    return;
  }
}

export async function currentStocks(prior,at,catalog,daily,read) {
  const lab=structuredClone(prior??{version:1,scored:0,missing:0,cursor:0,loss:{continuation:0,reversal:0,unchanged:0}});
  const names=matchedListings(catalog,daily);
  if(names.length) lab.volume=await dailyVolume(lab.volume,daily.date,at,names,read);
  if(!regularWindow(at) || !(names.length>=8 && Date.parse(daily.date)<=at && at-Date.parse(daily.date)<7*day)) {
    score(lab,[],at);
    return {...lab,checked:at,status:'Outside session or missing membership',checks:[],fresh:0};
  }
  const next=new Map(names.slice(0,6).map(r=>[r.key,r]));
  let cursor=lab.cursor;
  // Preserve the old cohort through settlement. Only advance the rotating
  // group when a new comparison is actually registered.
  if(!lab.pending || at>=lab.pending.end) {
    const rotate=names.slice(6);
    while(next.size<Math.min(10,names.length)) {
      const r=rotate[cursor%rotate.length];
      cursor=(cursor+1)%rotate.length;
      next.set(r.key,r);
    }
  }
  const batch=new Map(next);
  for(const r of lab.pending?.rows??[]) {
    const match=names.find(n=>n.key===r.key);
    if(match) batch.set(r.key,match);
  }
  const panels=[];
  const checks=[];
  let last=at;
  for(const {symbol,key} of batch.values()) {
    const check={symbol,key};
    checks.push(check);
    try {
      const page=await read(pricingOrigin+'/api/quote/'+symbol+'/chart?assetclass=stocks');
      requireData(page.at>=last);
      last=page.at;
      check.source=page.id;
      check.received=last;
      const prices=minutePrices(page,symbol);
      const latest=prices.at(-1);
      Object.assign(check,{count:prices.length,latest,age:last-latest.at});
      if(check.age<=5*minute) panels.push({...check,prices});
    } catch {check.missing=true;}
  }
  // A two-sided quote can keep the current price display available
  // during a chart interruption. It cannot reconstruct a missing minute.
  for(const c of checks.filter(c=>c.missing || last-c.latest.at>5*minute).slice(0,3)) {
    try {
      const page=await read(pricingOrigin+'/api/quote/'+c.symbol+'/info?assetclass=stocks');
      const mark=quote(page,c.symbol,c.key);
      if(page.at<last || !mark?.quoted) continue;
      last=page.at;
      c.fallback=mark;
    } catch {c.quoteUnavailable=true;}
  }
  const current=panels.filter(p=>last-p.latest.at<=5*minute);
  score(lab,current,last);
  if(!lab.pending) {
    freeze(lab,current.filter(r=>next.has(r.key)),last);
    if(lab.pending) lab.cursor=cursor;
  }
  return {...lab,checked:at,received:last,checks,fresh:current.length,membership:daily.id,
    status:current.length>=5?'Current minute prices':'Insufficient current prices'};
}
