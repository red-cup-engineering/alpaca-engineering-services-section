import { develop, estimate, finish, mean, pairedEvidence, register } from '@red-cup-engineering/financial-brokerage-engine/economic-research';
import { archivedStocks } from './daily-stocks.mjs';

export const treasury='https://home.treasury.gov';
const day=86400000;
const date=t=>new Date(t).toISOString().slice(0,10);
const clip=v=>Math.min(3,Math.max(-3,v));
const rms=xs=>Math.sqrt(mean(xs.map(x=>x*x)));
const changes=xs=>xs.slice(1).map((v,i)=>v-xs[i]);

// Treasury yields in basis points. Reject ambiguous or partial entries.
export function yieldCurve(page,year) {
  const xml=page.data.toString('utf8'),result={};
  if(!xml.trimEnd().endsWith('</feed>')) throw Error('incomplete-curve');
  for(const [entry] of xml.matchAll(/<entry\b[^>]*>[\s\S]*?<\/entry>/gu)) {
    const field=name=>{
      const hits=[...entry.matchAll(new RegExp('<d:'+name+'(?: [^>]*)?>([^<]+)</d:'+name+'>','gu'))];
      if(hits.length!==1) throw Error('invalid-field');
      return hits[0][1];
    };
    const d=field('NEW_DATE').slice(0,10);
    if(!d.startsWith(year+'-') || date(Date.parse(d))!==d || d>date(page.at) || result[d]) throw Error('invalid-date');
    result[d]=[2,10,30].map(term=>{
      const v=field('BC_'+term+'YEAR');
      if(!/^-?\d{1,2}(?:\.\d+)?$/u.test(v)) throw Error('invalid-yield');
      return Math.round(Number(v)*100);
    });
  }
  if(!Object.keys(result).length) throw Error('empty-curve');
  return result;
}

// Keep point-in-time membership. Retain a wider set for subsequent marks.
export function snapshot({at,received,id,gap,rows}) {
  const top=rows.slice().sort((a,b)=>b.feature-a.feature).slice(0,300);
  return {at,received,id,gap:Boolean(gap),marks:Object.fromEntries(top.map(r=>[r.key,[r.bid,r.sector]]))};
}

function panel(frames,curve) {
  const current=frames.at(-1);
  if(frames.length<18 || frames.slice(1).some(f=>f.gap) || !curve[date(current.at)]) return;
  const aligned=frames.filter(f=>curve[date(f.at)]);
  if(aligned.length<15) return;
  const rates=aligned.map(f=>curve[date(f.at)]);
  const factors={level:changes(rates.map(v=>v[1])),slope:changes(rates.map(v=>v[1]-v[0])),
    curvature:changes(rates.map(v=>2*v[1]-v[2]-v[0]))};
  const sectors=new Map();
  for(const [key,[price,sector]] of Object.entries(current.marks).slice(0,150)) {
    const history=aligned.map(f=>f.marks[key]?.[0]);
    if(!sector || price<500 || history.some(v=>!v)) continue;
    const moves=changes(history.map(Math.log));
    if(moves.some(r=>Math.abs(r)>0.25)) continue;
    if(!sectors.has(sector)) sectors.set(sector,[]);
    sectors.get(sector).push({key,moves});
  }
  const rows=[];
  for(const members of sectors.values()) {
    if(members.length<4) continue;
    const control=members[0].moves.map((_,i)=>mean(members.map(r=>r.moves[i])));
    for(const {key,moves} of members) {
      const residual=moves.map((r,i)=>r-control[i]),past=residual.slice(0,-1);
      const x={reaction:clip(residual.at(-1)/0.02),dispersion:clip(rms(past)/0.02)};
      for(const [name,delta] of Object.entries(factors)) {
        const prior=delta.slice(0,-1),scale=Math.max(1,rms(prior));
        // Estimate exposure before the shock, relative to sector peers.
        const exposure=mean(prior.map((v,i)=>(v-mean(prior))*past[i]))/(0.01*scale);
        x[name]=clip(exposure)*clip(delta.at(-1)/scale);
        x[name+'Shock']=clip(Math.abs(delta.at(-1))/scale);
      }
      rows.push({key,x,peers:members.map(r=>r.key)});
    }
  }
  return rows.length>=20 ? {at:current.at,rows,shock:Object.fromEntries(Object.entries(factors).map(([k,v])=>[k,v.at(-1)]))}:null;
}

function returns(keys,entry,exit) {
  const values=keys.map(k=>exit.marks[k]?.[0]/entry.marks[k]?.[0]-1);
  return values.every(v=>Number.isFinite(v) && Math.abs(v)<=0.25)?mean(values):null;
}

export function rateQuestion(frames,curve,at,sources,parent) {
  const groups=[];
  for(let i=17;i<frames.length-2;i++) {
    const entry=frames[i+1],exit=frames[i+2];
    if(entry.gap || exit.gap) continue;
    const p=panel(frames.slice(i-17,i+1),curve);
    if(!p) continue;
    const rows=[];
    for(const {key,x,peers} of p.rows) {
      const gain=returns([key],entry,exit),base=returns(peers,entry,exit);
      rows.push({x,gain,base,target:gain!==null && base!==null?gain-base:null});
    }
    if(rows.length>=20) groups.push({at:exit.at,rows});
  }
  const p=panel(frames.slice(-18),curve);
  const fit=groups.map(g=>({...g,rows:g.rows.filter(r=>r.target!==null)})).filter(g=>g.rows.length>=20);
  const model=develop(fit,['level','slope','curvature']);
  if(!model || !p) return;
  // Select before checking for missing future outcomes. Test every
  // later basket even when the fitted relationship predicts a small gain.
  const later=groups.filter(g=>g.at>model.through);
  const net=[];
  for(const g of later) {
    const top=g.rows.slice().sort((a,b)=>estimate(model,b.x)-estimate(model,a.x)).slice(0,8);
    if(top.every(r=>r.target!==null)) net.push(mean(top.map(r=>r.gain))-0.002-Math.max(0,mean(top.map(r=>r.base))));
  }
  model.missing=later.length-net.length;
  if(net.length) model.afterCosts=pairedEvidence(net,2);
  const ranked=p.rows.map(r=>({...r,predicted:estimate(model,r.x)})).sort((a,b)=>b.predicted-a.predicted);
  const slots=ranked.slice(0,8),forecast=mean(slots.map(r=>r.predicted));
  const q=register({at,subject:'US sector peers on '+date(p.at),model,days:2,parent,
    reason:'Discount rates can change faster than portfolios rebalance. Test delayed repricing of stocks with different yield exposures.',
    benchmark:'same-sector return',falsifier:'The basket fails to beat sector peers and cash after 20 basis points of round-trip costs.',
    inputs:{sources:structuredClone(sources),frames:frames.map(f=>f.id)}});
  return {...q,group:date(p.at),shock:p.shock,forecast,action:forecast>0.002 && model.check.mean>0 && model.afterCosts?.mean>0 && !model.missing?'simulate basket':'keep cash and track basket',
    basket:slots.map(r=>r.key),controls:slots.map(r=>r.peers),opposite:ranked.slice(-8).map(r=>r.key)};
}

function advance(s,frame) {
  const q=s.pending[0];
  if(!q || frame.at<=Date.parse(q.group)) return;
  // Only a subsequent session whose UTC date began after registration
  // can supply an entry. Never award forward credit for a backfill.
  if(frame.received<=q.at) return;
  const invalid=frame.gap || frame.received-frame.at>5*day;
  if(!invalid && !q.entry) {
    if(frame.at>q.at) q.entry=frame;
    return;
  }
  const get=keys=>invalid ? null:returns(keys,q.entry,frame);
  const basket=get(q.basket),controls=q.controls.map(get),opposite=get(q.opposite);
  const complete=[basket,opposite,...controls].every(Number.isFinite);
  const net=complete?basket-0.002:null,control=complete?mean(controls):null;
  const result=finish(q,{at:frame.received,source:frame.id,basket,control,opposite,net,
    strategy:complete && q.action==='simulate basket'?net:0,excess:complete?net-Math.max(0,control):null});
  if(result.entry) result.entry={id:q.entry.id,at:q.entry.at};
  s.closed=[...s.closed.slice(-63),result];
  s.pending=[];
}

export async function rates(previous,daily,prior,frames,at,read,earlierSamples) {
  const s=structuredClone(previous ?? {closed:[],pending:[],frames:[],curve:{},sources:{},units:'return'});
  if(!s.frames.length && prior?.date && earlierSamples) archivedStocks(prior,earlierSamples,f=>s.frames.push(snapshot(f)));
  for(const f of frames) {
    if(f.at<=s.frames.at(-1)?.at) continue;
    advance(s,f);
    s.frames.push(f);
  }
  s.frames=s.frames.slice(-56);
  if(!daily.date || s.frames.at(-1)?.id!==daily.id) return {...s,status:'Waiting for dated holdings'};
  const now=Math.max(at,daily.received);
  if(!(s.retry>now) || s.lastDate!==daily.date) {
    s.retry=now+3600000;
    s.lastDate=daily.date;
    try {
      for(const year of new Set(s.frames.map(f=>date(f.at).slice(0,4)))) {
        const page=await read(treasury+'/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value='+year,'bytes');
        const curve=yieldCurve(page,year);
        for(const d of Object.keys(s.curve)) if(d.startsWith(year+'-')) delete s.curve[d];
        Object.assign(s.curve,curve);
        s.sources[year]={id:page.id,at:page.at};
      }
      s.failed=false;
    } catch {s.failed=true;}
  }
  s.coverage={sessions:s.frames.length,yields:Object.keys(s.curve).length,through:daily.date};
  if(s.failed) return {...s,status:'Treasury response unavailable'};
  if(!s.pending.length && s.tried!==daily.date && s.curve[daily.date] && daily.latest===daily.date && now-Date.parse(daily.date)<5*day) {
    const q=rateQuestion(s.frames,s.curve,Math.max(now,...Object.values(s.sources).map(p=>p.at)),s.sources,s.closed.at(-1)?.id);
    if(q) {s.pending.push(q);s.tried=daily.date;}
  }
  return {...s,status:s.pending[0]?.entry?'Awaiting exit mark':s.pending.length?'Awaiting later entry mark':'Waiting for aligned yields and prices'};
}
