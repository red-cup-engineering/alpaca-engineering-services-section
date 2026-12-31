import { reports,driverPanel } from '@red-cup-engineering/issuer-research-media-service/filing-history';
import { issuerConceptCoherence } from '@red-cup-engineering/issuer-research-media-service/issuer-concept-coherence';
import { choose, investigateSource, nominate, portfolio, resolveForecast, resume, settlePortfolio, visit, shareWindow }
  from '@red-cup-engineering/financial-brokerage-engine/source-research';
import { matchedListings, readBars } from './us-bars.mjs';

const day=86400000;
const date=t=>new Date(t).toISOString().slice(0,10);
import { factsUrl as company } from '@red-cup-engineering/issuer-research-media-service/economic-drivers';
const valid=x=>{if(!x) throw Error('inconsistent-filing');};

async function discover(s,{item,page},at,read,sector) {
  let observations;
  try {observations=reports(page,item.cik);} catch {s.refused++;return;}
  const latest=observations.at(-1);
  if(observations.length<15 || page.at-latest.available>155*day) {s.refused++;return;}
  const gaap=page.data.facts['us-gaap'];
  const options=[];
  for(const [key,f] of Object.entries(gaap)) {
    if(!/^[A-Za-z][A-Za-z0-9]{1,139}$/u.test(key) || key==='Assets' || !Array.isArray(f?.units?.USD)) continue;
    const rows=driverPanel(f.units.USD,observations,page.at);
    if(rows.length<17 || rows.at(-1).at!==latest.at || !rows.some(r=>Math.abs(r.driver)>0.0001)) continue;
    options.push({key,quality:rows.length,rows});
  }
  s.coverage.eligible+=options.length;
  const candidates=[],verified=[];
  let received=Math.max(page.at,at);
  for(const option of choose(s,options,2)) {
    const {key}=option;
    const path='https://data.sec.gov/api/xbrl/companyconcept/CIK'+String(item.cik).padStart(10,'0')+'/us-gaap/'+key+'.json';
    let sheet,source,rows;
    try {
      source=await read(path);
      received=Math.max(received,source.at);
      valid(source.data.tag===key && source.data.taxonomy==='us-gaap' && Number(source.data.cik)===Number(item.cik));
      rows=driverPanel(source.data.units.USD,observations,page.at);
      valid(JSON.stringify(rows)===JSON.stringify(option.rows));
      const available=source.data.units.USD.filter(r=>Date.parse(r.filed)<=page.at);
      sheet=await issuerConceptCoherence({...source.data,units:{USD:available}},{source:path,observedAt:new Date(source.at).toISOString()});
      valid(!sheet.damage);
    } catch {visit(s,key,'Unavailable or conflicting',-3);s.coverage.failed++;continue;}
    verified.push({key,rows,sheet,source});
  }
  const shared=Math.min(...verified.map(v=>v.rows.length));
  for(const {key,rows,sheet,source} of verified) {
    const study=investigateSource(s,key,rows.slice(-shared),received);
    visit(s,key,study?'Evaluated':'Insufficient variation',study?.skill??-3);
    if(study) candidates.push({...study,source:source.id,received:source.at,coherence:sheet.id,revisions:sheet.borders});
  }
  const q=nominate(s,candidates,{asset:item.symbol,group:s.batch,exposure:sector,at:received,days:91,
    benchmark:'unchanged year-over-year revenue growth',unit:'next comparable filing growth',
    inputs:{issuer:item.cik,listing:item.key,facts:page.id,filing:latest.id,period:latest.at,filed:latest.filed,
      received:page.at,drivers:candidates.map(c=>[c.key,c.source,c.received,c.coherence,c.revisions])},
    mechanism:c=>'Test whether a shift in '+c.key+' as a share of assets precedes a change in sales growth for '+item.symbol+'.'});
  if(!q) return;
  q.baseline=latest.growth;
  q.invest=q.forecast>0;
  q.side=q.invest?'long':'cash';
  s.forecasts.push({id:q.id,at:q.at,asset:q.asset,forecast:q.forecast,belief:q.belief,baseline:q.baseline,
    inputs:q.inputs,next:received+7*day});
  return q;
}

// Check a previously registered issuer independently of today's index
// membership. New filings can resolve it but cannot change its baseline.
async function review(s,at,read) {
  const q=s.forecasts.find(f=>f.next<=at);
  if(!q) return;
  q.next=at+7*day;
  let page,rows;
  try {
    page=await read(company(q.inputs.issuer));
    rows=reports(page,q.inputs.issuer);
  } catch {q.next=at+day;return;}
  const next=rows.find(r=>r.at>q.inputs.period);
  if(!next && at-q.at<170*day) return;
  const original=rows.find(r=>r.id===q.inputs.filing);
  const admissible=next && original?.growth===q.baseline && next.available>q.at &&
    next.at-q.inputs.period>=65*day && next.at-q.inputs.period<=115*day;
  const result=resolveForecast(q,admissible?next.growth-q.baseline:null,page.at,page.id);
  s.latestForecast={asset:q.asset,belief:result.belief,status:result.status,result:result.result};
  const index=s.visits.find(v=>v.key===q.driver);
  if(index) visit(s,index.key,result.status,result.result.excess>0?3:-3);
  s.forecasts.splice(s.forecasts.indexOf(q),1);
}

function history(frames,key) {
  const returns=[];
  for(const [i,f] of frames.entries()) {
    if(!i || f.gap) continue;
    const gain=f.marks[key]?.[0]/frames[i-1].marks[key]?.[0]-1;
    if(Number.isFinite(gain) && Math.abs(gain)<0.25) returns.push([f.at,gain]);
  }
  return returns;
}

async function execute(s,daily,names,at,read) {
  // Require a subsequent published session, including after weekends.
  // Entry and liquidation use the same session to avoid crossing ex-dates.
  if(!s.portfolio || daily.date!==daily.latest || !daily.sessionDates) return;
  const target=daily.sessionDates.find(d=>Date.parse(d)+13*3600000>s.frozen);
  if(!target || daily.date<target) return;
  const trades=[];
  for(const [i,q] of s.pending.entries()) {
    const weight=s.portfolio.positions[i].weight;
    const trade={id:q.id,asset:q.asset,driver:q.study.key,entered:false,net:0};
    const identified=names.some(n=>n.key===q.inputs.listing);
    if(!identified || daily.date!==target || at-s.frozen>6*day) trade.incomplete=true;
    else {
      let tape;
      try {tape=await readBars(read,q.asset,daily.date);}
      catch {trade.incomplete=true;}
      if(tape) {
        const first=tape.bars.find(b=>b.slot===2),last=tape.bars.find(b=>b.slot===8);
        trade.source=tape.id;
        trade.received=tape.received;
        if(!first || first.at<=q.at) trade.incomplete=true;
        else {
          const outcome=shareWindow(q.at,first,last,weight?weight*100000:1000);
          trade.simulation=outcome;
          trade.entered=weight>0 && outcome.filled>0;
          trade.incomplete=outcome.incomplete;
          if(trade.entered) trade.net=outcome.net;
        }
      }
    }
    trades.push(trade);
  }
  settlePortfolio(s,trades);
}

export async function issuerDrivers(previous,pages,frames,catalog,daily,at,read) {
  const s=resume(previous);
  s.cycles++;
  const names=matchedListings(catalog,daily);
  await review(s,at,read);
  await execute(s,daily,names,at,read);
  s.coverage??={issuers:0,eligible:0,failed:0};
  if(!s.portfolio && daily.date && daily.date===daily.latest && !daily.blocked && frames.length &&
    at-Date.parse(daily.date)<5*day && s.forecasts.length<128) {
    s.batch??=s.cycles;
    for(const row of pages) {
      if(s.pending.length>=6 || s.forecasts.length>=128 || s.forecasts.some(q=>q.inputs.issuer===row.item.cik)) continue;
      const key=row.item.key.split('/').slice(1).join('/');
      const sector=frames.at(-1).marks[key]?.[1] ?? new Map(daily.sectors).get(key);
      if(!sector && !names.some(r=>r.key===row.item.key)) continue;
      s.coverage.issuers++;
      const q=await discover(s,row,at,read,sector??'Unclassified');
      if(q) {s.pending.push(q);s.forecasts.at(-1).driver=q.study.key;}
    }
    if(s.pending.length && (s.pending.length>=6 || s.cycles-s.batch>=2)) {
      s.portfolio=portfolio(s,s.pending,s.pending.map(q=>history(frames,q.inputs.listing.split('/').slice(1).join('/'))));
      s.frozen=Math.max(at,...s.pending.map(q=>q.at));
      s.calendar=daily.calendar;
      delete s.batch;
    }
  }
  s.status=s.portfolio?'Waiting for a subsequent session':'Surveying issuer disclosures';
  return s;
}
