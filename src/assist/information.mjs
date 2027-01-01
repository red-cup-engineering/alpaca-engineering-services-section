import {exploration,flow,spotFlow,informationStudy} from '@red-cup-engineering/financial-brokerage-engine/information';
import {getQuote,regularWindow,easternParts} from './issuer-pricing.mjs';
import {minutePrices} from './current-stocks.mjs';

export function cryptoFlow(page,key,since) {
  const rows=page.data?.trades?.[key];
  if(!Array.isArray(rows)) return;
  // Trade IDs can exceed the safe integer range in the decoded JSON.
  return flow(page,'Alpaca trades',rows.map(t=>({
    key:[t.t,t.i,t.p,t.s,t.tks].join('/'),time:Date.parse(t.t),size:t.s,
    sign:t.tks==='B'?1:t.tks==='S'?-1:0
  })),since);
}

export async function cryptoSignals(previous,lots,feed,read) {
  const signals=[],status={failures:0,reads:0},assets=[...lots.keys()];
  const targets=assets.map(key=>({...lots.get(key),key:lots.get(key).symbol,rule:key+':'+lots.get(key).lot,quality:1}));
  const explore=exploration(previous,targets.slice(2),2);
  // Collect the cross-venue leads before the local book. A local trade
  // can support or contradict the pressure at the external exchange.
  for(const q of [...targets.slice(0,2),...explore.selected]) {
    status.reads++;
    let signal;
    try {signal=await spotFlow(read,q.symbol,previous?.at);} catch {status.failures++;}
    explore.record(q.symbol,signal);
    if(signal) signals.push({...signal,symbol:q.symbol,rule:q.rule});
  }
  status.reads++;
  try {
    const page=await read(feed+'/v1beta3/crypto/us/trades?symbols='+assets.join(',')+'&limit=1000&sort=desc');
    for(const q of targets) {
      const signal=cryptoFlow(page,q.symbol+'/USD',previous?.at);
      if(!signal) continue;
      const external=signals.find(r=>r.symbol===q.symbol);
      if(external) {
        signal.values.crossVenue=signal.values.volume-external.values.volume;
        signal.reference=external.source;
        signal.start=Math.min(signal.start,external.start);
      }
      signals.push({...signal,symbol:q.symbol,rule:q.rule});
    }
  } catch {status.failures++;}
  status.visits=explore.visits();
  status.signals=signals.length;
  return {signals,status};
}

export const announcements='https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&owner=exclude&count=100&output=atom';
const day=86400000;
export function filingEvents(page,catalog) {
  const listings=new Map(),events=[];
  for(const r of catalog.rows) listings.set(r.cik,listings.has(r.cik)?null:r);
  for(const entry of page.data.toString('utf8').matchAll(/<entry>([\s\S]*?)<\/entry>/gu)) {
    const text=entry[1];
    const cik=Number(text.match(/<title>8-K(?:\/A)? - [^<]+\((\d{10})\) \(Filer\)<\/title>/u)?.[1]);
    const r=listings.get(cik);
    const accession=text.match(/accession-number=(\d{10}-\d{2}-\d{6})<\/id>/u)?.[1];
    const event=Date.parse(text.match(/<updated>([^<]+)<\/updated>/u)?.[1]);
    if(!r?.identity || !accession || !(event<=page.at && page.at-event<4*day) ||
      !text.includes('/Archives/edgar/data/'+cik+'/'+accession.replaceAll('-','')+'/'+accession+'-index.htm')) continue;
    const items=[...new Set([...text.matchAll(/\bItem (\d\.\d\d):/gu)].map(m=>m[1]))].sort();
    if(!items.length) continue;
    const values=Object.fromEntries(items.map(item=>['Item '+item,1]));
    if(items.length>1) values['Joint '+items.join('+')]=1;
    events.push({feed:'SEC 8-K',accession,cik,rule:r.identity,symbol:r.symbol,event,received:page.at,
      source:page.id,values,amendment:text.includes('<title>8-K/A ')});
  }
  return events;
}

function innovations(checks,catalog,archive) {
  const signals=[];
  for(const c of checks) {
    if(c.missing || !c.source || !(c.age<=120000)) continue;
    const listing=catalog.rows.find(r=>r.symbol===c.symbol && c.key.startsWith(r.identity+'/'));
    if(!listing) continue;
    const page={at:c.received,data:archive(c.source)};
    const prices=minutePrices(page,c.symbol).slice(-12);
    if(prices.length<12 || prices.some((p,i)=>i && p.at-prices[i-1].at!==60000)) continue;
    const returns=prices.slice(1).map((p,i)=>Math.log(p.price/prices[i].price));
    const mean=returns.slice(0,10).reduce((a,b)=>a+b)/10;
    const variance=returns.slice(0,10).reduce((s,x)=>s+(x-mean)**2,0)/10;
    if(!variance) continue;
    const shock=(returns.at(-1)-mean)/Math.sqrt(variance);
    signals.push({feed:'Nasdaq minute surprise',source:c.source,received:c.received,
      event:prices.at(-1).at,rule:listing.identity,symbol:c.symbol,values:{shock,drift:mean}});
  }
  return signals.sort((a,b)=>Math.abs(b.values.shock)-Math.abs(a.values.shock)).slice(0,3);
}

// Form 4 acceptance is an Eastern wall clock. Validate the offset
// against the same exchange clock used by the quote reader.
export function insiderEvents(notices,catalog) {
  const events=[];
  for(const n of notices) {
    const rows=catalog.rows.filter(r=>r.cik===n.cik && r.symbol===n.symbol);
    if(rows.length!==1 || !rows[0].identity || !/^\d{14}$/.test(n.accepted)) continue;
    const stamp=n.accepted,utc=Date.UTC(+stamp.slice(0,4),+stamp.slice(4,6)-1,+stamp.slice(6,8),
      +stamp.slice(8,10),+stamp.slice(10,12),+stamp.slice(12));
    const matches=[4,5].map(h=>utc+h*3600000).filter(t=>{
      const p=easternParts(t);
      return p.year+p.month+p.day+p.hour+p.minute===stamp.slice(0,12);
    });
    const event=matches[0];
    if(matches.length!==1 || event>n.observed || n.observed-event>=4*day || !['P','S'].includes(n.code)) continue;
    events.push({feed:'SEC Form 4',accession:n.accession,rule:rows[0].identity,symbol:n.symbol,
      event,received:n.observed,source:n.source,values:{purchase:n.code==='P'?1:-1}});
  }
  return events;
}

// Late filings keep their original receipt time through a market closure.
// Recheck listing identity at every leg, including after a ticker change.
export async function stockInformation(previous,catalog,current,at,read,archive,notices=[]) {
  const seen=new Set(previous?.accessions??[]);
  let waiting=[...(previous?.waiting??[])].filter(p=>at-p.event<4*day);
  let now=Math.max(at,current.received??0),failures=0,found=0;
  function enqueue(event) {
    if(seen.has(event.accession)) return;
    seen.add(event.accession);
    found++;
    const other=p=>p.rule!==event.rule || p.feed!==event.feed;
    if(waiting.some(p=>!other(p) && p.event>event.event)) return;
    waiting=waiting.filter(other);
    waiting.push(event);
  }
  for(const p of insiderEvents(notices,catalog)) enqueue(p);
  if(read.remaining()>30) {
    try {
      const page=await read(announcements,'bytes');
      now=Math.max(now,page.at);
      for(const event of filingEvents(page,catalog).sort((a,b)=>a.event-b.event)) {
        enqueue(event);
      }
    } catch {failures++;}
  }
  const quotes=[],signals=[];
  const active=new Map(catalog.rows.map(r=>[r.identity,r.symbol]));
  if(regularWindow(now)) {
    const needed=new Map((previous?.open??[]).map(p=>[p.rule,p.symbol]));
    const fresh=innovations(current.checks??[],catalog,archive);
    for(const p of [...waiting].reverse().concat(fresh)) {
      if(needed.size>=24 || needed.has(p.rule) || active.get(p.rule)!==p.symbol) continue;
      needed.set(p.rule,p.symbol);
      signals.push(p.accession?{...p,scheduled:now}:p);
    }
    for(const [rule,symbol] of needed) {
      if(active.get(rule)!==symbol || read.remaining()<=24) continue;
      let q;
      try {q=await getQuote(read,symbol,rule);} catch {failures++;continue;}
      if(!q?.quoted || q.at-q.traded>90000) continue;
      now=Math.max(now,q.at);
      quotes.push({...q,symbol,sent:read.sent(),received:q.at,time:q.traded,fee:Math.ceil(q.ask/400)});
    }
  }
  // A weekday clock alone cannot establish that the exchange opened.
  const tradable=quotes.length?signals:signals.filter(p=>!p.accession);
  const s=informationStudy(previous,'stocks',now,tradable,{rows:quotes},{found,failures,signals:tradable.length});
  s.waiting=waiting.filter(p=>!tradable.some(t=>t.accession===p.accession)).slice(-256);
  s.accessions=[...seen].slice(-512);
  return s;
}
