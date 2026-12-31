import { reconcileIssuerRevenueFacts } from '@red-cup-engineering/issuer-research-media-service/revenue-reconciliation';
import { createBeliefRecord, reviseBeliefRecord } from '@red-cup-engineering/trading-belief-service';
import { digest } from '@red-cup-engineering/financial-brokerage-engine/experiment';
import { matchedListings } from './us-bars.mjs';

const day=86400000;
const iso=t=>new Date(t).toISOString();
const request=(cik,asOf,companyfacts,maximumAgeDays)=>reconcileIssuerRevenueFacts({
  cik,asOf,periodKind:'quarter',maximumAgeDays,companyfacts});
const summary=({period,value,revision,witnesses})=>({period,value,revision,witnesses});

// Both years use the same point-in-time filing snapshot. Include revisions
// already disclosed at receipt. Never reconstruct an older trading decision.
export function revenueQuestion(listing,page) {
  const {key,symbol}=listing,cik=String(listing.cik).padStart(10,'0');
  const {data,at,id}=page,asOf=iso(at).slice(0,10);
  const current=request(cik,asOf,data,190);
  const base={key,cik,symbol,received:at,source:id,status:current.status,current:summary(current)};
  if(current.status!=='current') return base;
  const gaap=data.facts['us-gaap'];
  const target=Date.parse(current.period.end)-365*day;
  const entries=current.conceptCoverage.map(({concept})=>[concept,{units:{
    USD:(gaap[concept]?.units?.USD ?? []).filter(r=>Math.abs(Date.parse(r?.end)-target)<=8*day)}}]);
  const prior=request(cik,asOf,{cik:data.cik,entityName:data.entityName,
    facts:{'us-gaap':Object.fromEntries(entries)}},570);
  base.prior=summary(prior);
  if(prior.status!=='current' || prior.value<=0 || current.value<0 ||
     Math.abs(current.period.durationDays-prior.period.durationDays)>8)
    return {...base,status:'No comparable prior quarter'};
  const growth=current.value/prior.value-1;
  if(!Number.isFinite(growth) || growth===0) return {...base,status:'No directional change'};
  const direction=growth>0?'outperform':'underperform';
  const belief=createBeliefRecord({id:digest([key,id,at,growth]),heldDate:iso(at),
    proposition:symbol+' will '+direction+' the equal-weight stock panel over two sessions after '+
      (growth>0?'higher':'lower')+' year-over-year quarterly revenue.',
    affectedEntities:[{kind:'listing',identifier:key}],direction:growth>0?'increase':'decrease',
    magnitude:Math.abs(growth),confidence:0,horizon:{amount:2,unit:'days'},
    falsifier:'Reject if the signed relative price change is zero or negative at the second close after baseline.',
    supportingObservations:[id]});
  return {...base,growth,belief,status:'Awaiting baseline'};
}

function advance(s,names,daily,at) {
  if(!daily.date || daily.date===s.date || daily.date!==daily.latest || daily.blocked) return;
  const prices=new Map(daily.study.previous);
  const marks=new Map(names.map(({key})=>[key,prices.get(key.slice(key.indexOf('/')+1))]));
  const before=new Map(s.prices);
  const changes=new Map();
  for(const [key,price] of marks) {
    const ratio=price/before.get(key);
    if(ratio>=0.7 && ratio<=1.3) changes.set(key,ratio);
  }
  const missing=daily.sessions!==s.session+1 || changes.size<Math.max(16,before.size*0.85);
  const panel=missing?null:[...changes.values()].reduce((a,b)=>a+b,0)/changes.size;
  const pending=[];
  for(const row of s.pending) {
    // The first eligible close must be on a later calendar date.
    if(Date.parse(daily.date)<=row.received) {pending.push(row);continue;}
    if(!row.path && marks.has(row.key) && Date.parse(daily.date)-row.received<=5*day) {
      row.path=[daily.id];row.relative=0;row.asset=1;row.panel=1;
      row.status='Tracking';pending.push(row);continue;
    }
    if(!row.path || missing || !changes.has(row.key)) row.status='Incomplete';
    else {
      row.path.push(daily.id);
      row.asset*=changes.get(row.key);
      row.panel*=panel;
      row.relative=row.asset-row.panel;
      if(row.path.length<3) {pending.push(row);continue;}
      row.status=row.relative*Math.sign(row.growth)>0?'Supported':'Rejected';
    }
    row.belief=reviseBeliefRecord({...row.belief,
      contraryObservations:row.status==='Rejected'?row.path:[],
      supportingObservations:row.status==='Supported'?[row.source,...row.path]:[row.source]},
      {at:iso(Math.max(at,daily.received)),note:row.status});
    s.completed.push(row);
    s.counts[row.status]++;
  }
  s.completed=s.completed.slice(-12);
  Object.assign(s,{pending,prices:[...marks],date:daily.date,session:daily.sessions});
}

export async function revenueStudy(previous,catalog,daily,at,read,consume) {
  const s=structuredClone(previous ?? {pending:[],completed:[],seen:{},lastFiling:{},counts:{
    Supported:0,Rejected:0,Incomplete:0,unavailable:0,excluded:0,examined:0}});
  const names=matchedListings(catalog,daily);
  if(!names.length) return s;
  advance(s,names,daily,at);
  const pending=new Set(s.pending.map(r=>r.key));
  const eligible=names.filter(r=>!pending.has(r.key) && !(s.seen[r.key]>at))
    .sort((a,b)=>(s.seen[a.key]??0)-(s.seen[b.key]??0));
  if(!eligible.length) return s;
  s.latest=[];
  for(const item of eligible.slice(0,2)) {
    s.counts.examined++;
    let row;
    try {
      const cik=String(item.cik).padStart(10,'0');
      const page=await read('https://data.sec.gov/api/xbrl/companyfacts/CIK'+cik+'.json');
      consume?.({item,page});
      row=revenueQuestion(item,page);
    } catch {
      row={symbol:item.symbol,status:'Unavailable'};
      s.counts.unavailable++;
    }
    s.seen[item.key]=at+(row.status==='Unavailable'?day:7*day);
    if(row.belief) {
      const filing=digest([row.current,row.prior]);
      if (s.lastFiling[item.key]===filing) {
        delete row.belief;
        row.status='Already studied';
        s.counts.excluded++;
      } else {
        s.lastFiling[item.key]=filing;
        s.pending.push(row);
      }
    }
    else if(row.status!=='Unavailable') s.counts.excluded++;
    s.latest.push(row);
  }
  return s;
}

export function revenueReport(s) {
  if(s) return {counts:s.counts,latest:s.latest,open:s.pending.length,
    examples:s.pending.slice(-3),completed:s.completed.slice(-3)};
}
