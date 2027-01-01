import { factsUrl,issuerEvidence,subsequentFiling } from '@red-cup-engineering/issuer-research-media-service/economic-drivers';
import { observePolicies,testValue,observeExperiment,calibrate,propose,followTopic,resumeInquiries,settle } from '@red-cup-engineering/financial-brokerage-engine/investigations';
import { unit } from '@red-cup-engineering/financial-brokerage-engine/experiment';

export const pricingOrigin='https://api.nasdaq.com';
const day=86400000;
const eastern=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hourCycle:'h23',
  hour:'2-digit',minute:'2-digit',weekday:'short',year:'numeric',month:'2-digit',day:'2-digit'});
export const easternParts=ms=>Object.fromEntries(eastern.formatToParts(ms).map(p=>[p.type,p.value]));
export function tradeTime(text) {
  const m=/^([A-Z][a-z]{2} \d{1,2}, \d{4} \d{1,2}:\d{2} [AP]M) ET$/u.exec(text);
  if(!m) return;
  const utc=Date.parse(m[1]+' UTC');
  if(!Number.isSafeInteger(utc)) return;
  return [4,5].map(offset=>utc+offset*3600000).find(t=>{
    const p=easternParts(t);
    return Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute)===utc;
  });
}
export function regularWindow(time) {
  if(!Number.isSafeInteger(time)) return false;
  const parts=easternParts(time);
  const minute=Number(parts.hour)*60+Number(parts.minute);
  return !['Sat','Sun'].includes(parts.weekday) && minute>=570 && minute<960;
}

function micros(v) {
  if(!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,6})?$/u.test(v)) return 0;
  const n=Math.round(Number(v.replace(/[$,]/gu,''))*unit);
  return Number.isSafeInteger(n)?n:0;
}

export function quote(page,symbol,rule) {
  const data=page.data?.data;
  if(data?.symbol!==symbol || data.assetClass!=='STOCKS') return;
  const p=data.primaryData;
  const bid=micros(p.bidPrice),ask=micros(p.askPrice),buySize=Number(p.bidSize),sellSize=Number(p.askSize);
  const traded=tradeTime(p.lastTradeTimestamp);
  // Require a positive venue status plus matching trade and receipt windows.
  // A stale display or a quote crossing the closing bell cannot be used.
  const regular=['Market Open','U.S. Trading Session'].includes(data.marketStatus) &&
    regularWindow(traded) && regularWindow(page.at);
  const session=regular?'regular':'unavailable';
  const quoted=Boolean(regular && p.isRealTime===true && traded<=page.at && page.at-traded<=600000 && bid>0 && ask>=bid &&
    Number.isSafeInteger(buySize)&&Number.isSafeInteger(sellSize)&&Math.min(buySize,sellSize)>0);
  return {rule,source:page.id,at:page.at,bid,ask,buySize,sellSize,traded,session,quoted};
}
export const getQuote=async(read,symbol,rule)=>quote(await read(pricingOrigin+'/api/quote/'+symbol+'/info?assetclass=stocks'),symbol,rule);

export function consensus(page,symbol) {
  const data=page.data?.data,r=data?.quarterlyForecast?.rows?.[0];
  if(data?.symbol?.toUpperCase()!==symbol || !r || !Number.isSafeInteger(r.noOfEstimates) || r.noOfEstimates<1 ||
    ![r.lowEPSForecast,r.consensusEPSForecast,r.highEPSForecast].every(Number.isFinite) ||
    !(r.lowEPSForecast<=r.consensusEPSForecast && r.consensusEPSForecast<=r.highEPSForecast) ||
    !/^[A-Z][a-z]{2} \d{4}$/u.test(r.fiscalEnd)) return;
  return {source:page.id,received:page.at,period:r.fiscalEnd,eps:r.consensusEPSForecast,
    low:r.lowEPSForecast,high:r.highEPSForecast,count:r.noOfEstimates,up:r.up,down:r.down};
}

// Hold the sales multiple and share count fixed. This is a break-even
// scenario relative to a five-session-old close, not an EPS forecast.
export function repricing(daily,frames,item) {
  const key=item.key.slice(item.key.indexOf('/')+1);
  const current=new Map(daily.study.previous).get(key);
  const prior=frames.at(-6);
  const same=frames.at(-1)?.id===daily.id;
  const earlier=same && !frames.slice(-5).some(f=>f.gap) && prior?.marks[key]?.[0];
  if(!(current>0)) return;
  return {reference:(earlier||current)/100,mark:current/100,asOf:daily.date,anchor:earlier?prior.id:daily.id,
    sessions:earlier?5:0,source:daily.id};
}

export async function checkedQuote(q,catalog,read,chart) {
  if(!catalog.rows.some(r=>r.symbol===q.asset && r.cik===q.cik && r.identity===q.market.identity))
    return {reason:'Listing changed'};
  const page=await read(pricingOrigin+'/api/quote/'+q.asset+'/chart?assetclass=stocks');
  const price=chart(page,q.asset).at(-1);
  const mark=await getQuote(read,q.asset,q.market.rule);
  if(!mark?.quoted || mark.at<page.at || mark.at-price.at>3*60000 || mark.at-page.at>30000)
    return {reason:'No fresh two-sided market',at:mark?.at};
  if(Math.abs(2*price.price*unit/(mark.bid+mark.ask)-1)>0.015)
    return {reason:'Chart and market disagree',at:mark.at};
  return {...mark,check:page.id};
}

export async function stockInvestigations(previous,pages,daily,frames,catalog,at,read,archive,chart) {
  const s=resumeInquiries(previous,at);
  await followTopic(s,at,read,archive);
  if(chart) await observePolicies(s,at,read,archive,q=>checkedQuote(q,catalog,read,chart),regularWindow(at),daily);
  if(chart) await testValue(s,at,q=>checkedQuote(q,catalog,read,chart),regularWindow(at));
  for(const q of s.pending.filter(q=>q.screen && q.external && !q.external.exit &&
    (!q.external.execution || q.external.execution.entered)).sort((a,b)=>Number(!a.external.plan)-Number(!b.external.plan)||
      (a.marketCheck??0)-(b.marketCheck??0)).slice(0,3)) {
    q.marketCheck=at;
    let book;
    if(q.external.qualified && catalog.rows.some(r=>r.symbol===q.asset && r.cik===q.cik && r.identity===q.market.identity)) {
      try {
        book=await getQuote(read,q.asset,q.market.rule);
        q.quoteCheck={at,source:book?.source,received:book?.at,traded:book?.traded,
          status:book?.quoted?'Quote received':book?.session==='unavailable'?'Regular session unconfirmed':'No fresh two-sided quote'};
      } catch {s.failures++;q.quoteCheck={at,status:'Quote source unavailable'};}
    }
    observeExperiment(s,q,at,book);
  }
  const due=s.pending.find(q=>q.next<=at);
  if(due) {
    due.next=at+7*day;
    try {
      const page=await read(factsUrl(due.cik));
      const evidence=subsequentFiling(page,due);
      if(evidence || at-due.at>170*day)
        settle(s,due,{...(evidence??{invalid:true}),source:page.id,at:page.at});
    } catch {s.failures++;due.next=at+day;}
  }
  for(const q of s.pending.filter(q=>!q.execution || q.execution.entered && !q.exit).slice(0,4)) {
    let later;
    const current=catalog.rows.some(r=>r.symbol===q.asset && r.cik===q.cik && r.identity===q.market.identity);
    if(current && q.market.quoted) {
      try {later=await getQuote(read,q.asset,q.market.rule);} catch {s.failures++;}
    }
    if(!q.execution) calibrate(s,q,later,at);
    else if(at-q.execution.at>=12*60000) {
      const valid=later?.quoted && later.traded>q.market.traded && later.session==='regular' &&
        later.at-q.execution.at<=22*60000;
      q.exit=valid?{source:later.source,at:later.at,netMicros:later.bid-q.execution.ask-2*q.cost}:
        {incomplete:true,at,netMicros:-q.execution.ask-q.cost};
    }
  }
  s.status='Waiting for another eligible disclosure';
  if(!daily?.date || daily.date!==daily.latest || daily.blocked || at-Date.parse(daily.date)>5*day || s.pending.length>=128) return s;
  for(const {item,page} of pages) {
    const {symbol,cik}=item;
    if(!/^[A-Z]{1,5}$/u.test(symbol)) continue;
    let e;
    try {e=issuerEvidence(page,cik);} catch {s.failures++;continue;}
    const anchor=repricing(daily,frames,item);
    if(!e || !anchor || e.measures.length<2 || s.seen.includes(cik+'/'+e.period)) continue;
    const subject=e.issuer.replace(/\b(?:incorporated|inc|corp|corporation|ltd|company|plc|holdings|co)\b.*$/iu,'').trim()||symbol;
    let actual,estimates;
    try {estimates=consensus(await read(pricingOrigin+'/api/analyst/'+symbol+'/earnings-forecast'),symbol);}
    catch {s.failures++;}
    try {actual=await getQuote(read,symbol,item.key);} catch {s.failures++;}
    const book=actual??{at:page.at,rule:item.key,quoted:false,bid:0,ask:0,session:'unavailable',source:anchor.source};
    const midpoint=book.quoted?(book.bid+book.ask)/(2*unit):anchor.mark;
    const market={...anchor,...book,anchorSource:anchor.source,ticker:symbol,asset:symbol,key:cik+'/'+e.period,
      mid:midpoint,period:e.period,subject,estimates,identity:item.key.split('/')[0],
      hurdle:(midpoint/anchor.reference-1)*(1+e.latest.growth),close:page.at+170*day};
    market.at=Math.max(market.at,estimates?.received??0,daily.received??0);
    const q=await propose(s,e,market,read);
    if(q) {s.status='Waiting for later prices and the next original filing';break;}
  }
  return s;
}
