const day=86400000;
const tags=['Revenues','RevenueFromContractWithCustomerExcludingAssessedTax','SalesRevenueNet'];
const valid=x=>{if(!x) throw Error('inconsistent-filing');};

// Use only the original filing that reports its own period. Joining on
// accession as well as end date prevents a later comparative or amended
// value from entering an earlier training observation.
function original(f,cutoff) {
  const end=Date.parse(f.end),filed=Date.parse(f.filed);
  return ['10-Q','10-K'].includes(f.form) && /^\d{10}-\d\d-\d{6}$/u.test(f.accn) &&
    Number.isSafeInteger(f.val) && end<=filed && filed<=end+110*day && filed<=cutoff;
}
function balance(list,cutoff) {
  const out=new Map();
  for(const f of list??[]) {
    if(f.start || !original(f,cutoff)) continue;
    const key=f.end+'/'+f.accn;
    out.set(key,out.has(key) && out.get(key)!==f.val?null:f.val);
  }
  return out;
}

export function reports(page,cik) {
  valid(Number(page.data.cik)===Number(cik));
  const gaap=page.data.facts?.['us-gaap'];
  const assets=balance(gaap.Assets?.units?.USD,page.at),events=new Map();
  for(const tag of tags) for(const f of gaap[tag]?.units?.USD??[]) {
    if(!original(f,page.at) || f.val<=0) continue;
    const days=(Date.parse(f.end)-Date.parse(f.start))/day+1;
    if(!(f.form==='10-K'?days>=330 && days<=380:days>=70 && days<=110)) continue;
    const id=f.end+'/'+f.accn;
    if(!(assets.get(id)>0)) continue;
    const existing=events.get(f.end);
    if(!existing || existing.filed>f.filed) events.set(f.end,{id,at:Date.parse(f.end),form:f.form,tag,fy:Number(f.fy),fp:f.fp,
      filed:f.filed,available:Date.parse(f.filed),assets:assets.get(id),sales:f.val});
    else if(existing.filed===f.filed && (existing.sales!==f.val || existing.id!==id)) existing.conflict=true;
  }
  const rows=[...events.values()].filter(r=>!r.conflict).sort((a,b)=>a.at-b.at);
  // Replace each full-year amount with the first-filed fourth quarter
  // implied by that fiscal year. Do not mix annual and quarterly growth.
  for(const [i,r] of rows.entries()) {
    if(r.form!=='10-K') continue;
    const interim=rows.slice(Math.max(0,i-3),i);
    if(interim.length!==3 || interim.some((f,j)=>f.form!=='10-Q' || f.available>=r.available ||
        Math.abs((r.at-f.at)/day-(3-j)*91)>13)) {r.sales=null;continue;}
    r.sales-=interim.reduce((sum,f)=>sum+f.sales,0);
    r.components=interim.map(f=>f.id);
  }
  const observations=[];
  for(const r of rows) {
    if(!(r.sales>0)) continue;
    const prior=rows.find(v=>v.sales>0 && v.form===r.form && Math.abs((r.at-v.at)/day-365)<=9 && v.available<r.available);
    if(prior) observations.push({...r,growth:r.sales/prior.sales-1,base:prior.id});
  }
  return observations;
}

export function driverPanel(list,events,at) {
  const values=balance(list,at),rows=[];
  for(const [i,r] of events.entries()) {
    const value=values.get(r.id);
    if(!Number.isFinite(value)) {rows.length=0;continue;}
    if(i && (r.at-events[i-1].at>115*day || r.at-events[i-1].at<65*day || r.available<=events[i-1].available)) rows.length=0;
    rows.push({...r,ratio:value/r.assets});
  }
  return rows.slice(1).map((r,i)=>{
    const next=rows[i+2];
    return {at:r.at,available:r.available,source:r.id,driver:r.ratio-rows[i].ratio,local:r.growth,
      ...(next && {labelAt:next.available,target:next.growth-r.growth})};
  });
}
