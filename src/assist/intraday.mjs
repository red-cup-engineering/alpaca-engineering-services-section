import { gunzipSync } from 'node:zlib';
import { rankFrame, rankingReport, startRanking, refreshChallenger } from '@red-cup-engineering/financial-brokerage-engine/ranking';

const cash='https://www.cashmarket.deutsche-boerse.com', files='https://mfs.deutsche-boerse.com';
export const stockOrigins=[cash,files];
const minute=60000, day=1440*minute;
const check=ok=>{ if (!ok) throw Error('invalid-intraday-source'); };
const source='Deutsche Börse · Tradegate XGAT · EUR · delayed 15 minutes';
const listing=cash+'/cash-en/trading/Tradable-Instruments-Xetra/Downloads/xetra-downloads';
const fileTime=name=>{
  const match=/^DGAT-pretrade-(\d{4}-\d\d-\d\dT\d\d)_(\d\d)\.json\.gz$/.exec(name);
  return match ? Date.parse(match[1]+':'+match[2]+':00Z') : NaN;
};

export function stockRedirect(from,to) {
  const name=from.pathname.slice('/api/download/'.length);
  return from.origin===files && from.pathname==='/api/download/'+name && Number.isFinite(fileTime(name)) &&
    to.origin==='https://storage.googleapis.com' &&
    to.pathname==='/mv-cef-prod-europe-west3-private-min-by-min-files/DGAT/'+name;
}

// Xetra classifies the security. The price always comes from XGAT.
// Never use the local mnemonic as a US ticker.
async function directory(read) {
  const index=await read(listing,'bytes');
  const path=index.data.toString().match(/href="(?:https:\/\/www\.cashmarket\.deutsche-boerse\.com)?(\/resource\/blob\/1528\/[a-f0-9]{32}\/data\/t7-xetr-allTradableInstruments\.csv)"/)?.[1];
  check(path);
  const page=await read(cash+path,'bytes');
  const [market,stamp,columns,...lines]=page.data.toString('latin1').split(/\r?\n/);
  const names=columns.split(';');
  check(market==='Market:;XETR' && names[3]==='ISIN' && names[18]==='Instrument Type');
  const date=stamp.match(/^Date Last Update:;(\d\d)\.(\d\d)\.(\d{4})/)?.slice(1).reverse().join('-');
  const age=page.at-Date.parse(date);
  check(age>=-day && age<=7*day);
  const shares={};
  for (const line of lines) {
    const r=line.split(';');
    if (r[0]==='Active' && r[1]==='Active' && r[18]==='CS' && /^US[A-Z0-9]{9}\d$/.test(r[3]))
      shares[r[3]]=r[2].trim().replace(/\s+/g,' ');
  }
  check(Object.keys(shares).length>=100);
  return {at:page.at,id:page.id,date,shares};
}

// Stream the records by line within a bounded decompression buffer. A
// withdrawal supersedes an earlier valid quote in the same minute.
export function minuteFrame(page,start,shares) {
  const bytes=gunzipSync(page.data,{maxOutputLength:96*1024*1024});
  const end=start+minute,latest=new Map();
  check(end+15*minute<=page.at);
  for (let offset=0;offset<bytes.length;) {
    let next=bytes.indexOf(10,offset);
    if (next<0) next=bytes.length;
    const line=bytes.toString('utf8',offset,next);
    offset=next+1;
    if (!line.trim()) continue;
    const r=JSON.parse(line),isin=r.instrumentIdentificationCode;
    if (r.venue!=='XGAT' || r.priceCurrency!=='EUR' || r.priceNotation!=='MONE' ||
        !Object.hasOwn(shares,isin)) continue;
    const published=Date.parse(r.publicationDateAndTime);
    if (!(published>=start && published<end)) continue;
    const last=latest.get(isin);
    if (last && last.time>r.publicationDateAndTime) continue;
    const item={time:r.publicationDateAndTime};
    latest.set(isin,item);
    const b=r.side?.BUYI?.[0],a=r.side?.SELL?.[0];
    if (!b || !a || ![b,a].every(q=>Number.isFinite(q.price) && q.price>0 && q.price<1e6 &&
      Number.isFinite(q.quantity) && q.quantity>=1 && Date.parse(q.updateDateAndTime)<=published &&
      end-Date.parse(q.updateDateAndTime)<2*minute) || a.price<=b.price || a.price/b.price>1.1) continue;
    const bid=Math.round(b.price*1e6),ask=Math.round(a.price*1e6);
    if (ask<=bid || bid<10000) continue;
    item.quote={key:'XGAT/EUR/'+isin,symbol:isin,bid,ask,fee:0,
      feature:(b.quantity-a.quantity)/(a.quantity+b.quantity),
      updated:Math.min(Date.parse(b.updateDateAndTime),Date.parse(a.updateDateAndTime)),published};
  }
  const rows=[...latest.values()].flatMap(r=>r.quote ? [r.quote] : []).sort((a,b)=>a.key.localeCompare(b.key));
  return {at:end,received:page.at,id:page.id,rows,historical:true};
}

export async function intradayStocks(prior,at,read) {
  const state=structuredClone(prior ?? {study:startRanking('intraday'),backfill:startRanking('intraday')});
  if (state.retry>at) return state;
  const load=async name=>minuteFrame(await read(files+'/api/download/'+name,'bytes'),fileTime(name),state.directory.shares);
  let stage='security directory';
  delete state.failureStage;
  let replaying=false;
  state.checkedAt=at;
  try {
    if (!state.directory || at-state.directory.at>=day) state.directory=await directory(read);
    stage='minute index';
    const index=await read(files+'/api/DGAT-pretrade');
    check(index.data.SourcePrefix==='DGAT-pretrade' && Array.isArray(index.data.CurrentFiles));
    const eligible=index.data.CurrentFiles.filter(name=>fileTime(name)+16*minute<=at && at-fileTime(name)<5*day)
      .sort().reverse();
    check(eligible.length);
    let name=eligible[0];
    delete state.unavailable;
    if (!state.checked || fileTime(name)>state.checked) {
      stage='current minute';
      let frame;
      for(const candidate of eligible.slice(0,4)) {
        if(state.checked && fileTime(candidate)<=state.checked) break;
        try {frame=await load(candidate);name=candidate;break;}
        catch {(state.unavailable??=[]).push(candidate);}
      }
      check(frame);
      state.checked=fileTime(name);
      state.lastCount=frame.rows.length;
      if (frame.rows.length) {
        rankFrame(state.study,frame);
        refreshChallenger(state.study,frame.received);
        state.latest={at:frame.at,received:frame.received,id:frame.id,count:frame.rows.length,
          examples:frame.rows.slice(0,6).map(({symbol,updated,published})=>({isin:symbol,name:state.directory.shares[symbol],updated,published}))};
      }
    }
    state.status=state.latest?.at===state.checked+minute ? 'Observed' : 'No qualifying quotes in this minute';
    if (at-state.checked>30*minute) state.status='No recent minute available';
    state.retry=at+4*minute;
    replaying=true;
    stage='prior session';
    // Bootstrap a separate historical replay from the prior available
    // session. Cap network and disk use per tick. Never splice in a later
    // day when older files disappear from the exchange.
    if (!state.archiveDay) {
      const previous=eligible.find(n=>fileTime(n)<Math.floor(at/day)*day && n.includes('T15_30'));
      if (previous) state.archiveDay=previous.slice(14,24);
    }
    if (state.archiveDay && state.backfill.observations<32) {
      const batch=eligible.filter(n=>n.slice(14,24)===state.archiveDay && /T1[456]_[0-5][05]\./.test(n) &&
        fileTime(n)+minute>(state.backfill.at ?? 0)).reverse().slice(0,Math.min(3,32-state.backfill.observations));
      for (const entry of batch) rankFrame(state.backfill,await load(entry));
      refreshChallenger(state.backfill,at);
      state.archiveStatus=batch.length ? 'Replaying closed minutes' : 'No further archived minutes';
    }
    if (state.backfill.observations>=32) state.archiveStatus='Replay complete';
  } catch (error) {
    if (replaying) state.archiveStatus='Replay incomplete';
    else state.status='Capture incomplete';
    state.failureStage=stage;
    state.failure=at;
    state.retry=at+5*minute;
  }
  return state;
}

export function intradayReport(state) {
  if (!state) return;
  const {status,latest,checked,lastCount,archiveStatus,archiveDay}=state;
  return {source,unavailable:state.unavailable,failureStage:state.failureStage,checkedAt:state.checkedAt,status,latest,checked,lastCount,archiveStatus,archiveDay,
    securityDate:state.directory?.date,securitySource:state.directory?.id,
    research:rankingReport(state.study),archive:rankingReport(state.backfill)};
}
