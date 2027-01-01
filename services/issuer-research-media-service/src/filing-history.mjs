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

// Period amounts must come from the original accession. Quarter four
// subtracts the other three standalone amounts from the annual total.
function amounts(facts,events,at) {
  const sums=new Map();
  for(const f of facts) {
    if(!f.start || !original(f,at)) continue;
    const days=(Date.parse(f.end)-Date.parse(f.start))/day+1;
    if(!(f.form==='10-K'?days>=330 && days<=380:days>=70 && days<=110)) continue;
    const key=f.end+'/'+f.accn;
    sums.set(key,sums.has(key)&&sums.get(key)!==f.val?null:f.val);
  }
  return events.map(r=>{
    const n=sums.get(r.id);
    if(!r.components || !Number.isFinite(n)) return n;
    const interim=r.components.map(id=>sums.get(id));
    if(interim.every(Number.isFinite)) return n-interim.reduce((a,b)=>a+b,0);
  });
}

// Search actual USD concepts, including previously unseen names. Keep
// stocks and flows distinct. Express movement as year-over-year change
// in share of assets, in percentage points, to reduce seasonality.
export function statementPanel(page,cik,filing,wanted) {
  const all=reports(page,cik);
  const end=all.findIndex(r=>r.id===filing);
  if(end<21) return;
  const history=all.slice(end-21,end+3);
  if(history.some((r,i)=>i && (r.available<=history[i-1].available ||
    Math.abs((r.at-history[i-1].at)/day-91)>18))) return;
  const fields=[];
  for(const [tag,f] of Object.entries(page.data.facts['us-gaap'])) {
    if(wanted && !wanted.includes(tag)) continue;
    const list=f.units?.USD;
    if(!Array.isArray(list)||list.length<22||!/^[A-Z][A-Za-z0-9]{2,145}$/u.test(tag)||
      tag==='Assets'||tags.includes(tag)) continue;
    const instant=balance(list,page.at);
    const stock=instant.has(history[21].id);
    const raw=stock?history.map(r=>instant.get(r.id)):amounts(list,history,page.at);
    if(!raw.slice(0,22).every(Number.isFinite)) continue;
    const ratios=raw.map((x,i)=>Number.isFinite(x)?100*x/history[i].assets:null);
    const values=ratios.slice(4).map((v,i)=>v===null||ratios[i]===null?null:v-ratios[i]);
    if(!wanted && new Set(values.slice(0,10)).size<5) continue;
    const label=typeof f.label==='string'&&f.label.length<110?f.label:tag.replace(/([a-z])([A-Z])/gu,'$1 $2');
    fields.push({tag,label,kind:stock?'balance':'quarterly amount',values});
  }
  return {fields,events:history.slice(4).map(({id,available,at,growth})=>({id,available,at,growth}))};
}

// Reuse the accession and Q4 rules for both the historical search and
// the later directed concept read. A balance is never added over a year.
function series(list,rows,at,stock) {
  if(!stock) return amounts(list,rows,at);
  const map=balance(list,at);
  return rows.map(r=>map.get(r.id));
}

export function operatingHistory(page,q) {
  const all=reports(page,q.cik);
  const end=all.findIndex(r=>r.id===q.filing);
  if(end<17 || end!==all.length-1) return;
  const rows=all.slice(Math.max(0,end-24));
  if(rows.at(-4).id!==q.baseId || rows.at(-4).sales!==q.base ||
     rows.some((r,i)=>i && (r.available<=rows[i-1].available ||
       Math.abs((r.at-rows[i-1].at)/day-91)>18 || i>=4 && r.base!==rows[i-4].id))) return;
  const gaap=page.data.facts['us-gaap'];
  const shares=balance(gaap.CommonStockSharesOutstanding?.units?.shares,page.at).get(q.filing);
  const fields=[];
  for(const [tag,f] of Object.entries(gaap)) {
    if(!/^[A-Z][A-Za-z0-9]{2,130}$/u.test(tag) || tags.includes(tag)) continue;
    // Allow measured output as well as working capital, capacity and
    // expenses. Exclude share counts as a proxy for physical production.
    for(const [unit,list] of Object.entries(f.units??{})) {
      if(!Array.isArray(list) || list.length<rows.length-5) continue;
      const physical=/^(barrels|tons|tonnes|kg|gallons|MWh|units|customers|subscribers|employees)$/iu.test(unit);
      if(!physical && !(unit==='USD' &&
        /Inventory|Receivable|Payable|ContractWithCustomerLiability|DeferredRevenue|PropertyPlantAndEquipment|CostOf|Expense|GrossProfit|OperatingIncomeLoss|Assets$|Backlog/u.test(tag))) continue;
      const stock=balance(list,page.at).has(rows.at(-6).id);
      const values=series(list,rows,page.at,stock);
      if(!values.slice(0,-5).every(n=>n>0)) continue;
      fields.push({tag,unit,stock,values});
    }
  }
  const profit=amounts(gaap.OperatingIncomeLoss?.units?.USD??[],rows,page.at);
  return {rows,shares,profit,fields};
}

export function conceptURL(cik,tag) {
  valid(Number.isSafeInteger(cik) && cik>0 && cik<1e10 && /^[A-Z][A-Za-z0-9]{2,130}$/u.test(tag));
  return 'https://data.sec.gov/api/xbrl/companyconcept/CIK'+String(cik).padStart(10,'0')+'/us-gaap/'+tag+'.json';
}

export function confirmConcept(page,cik,field,rows) {
  const {data,at}=page;
  valid(Number(data.cik)===cik && data.taxonomy==='us-gaap' && data.tag===field.tag);
  const values=series(data.units[field.unit],rows,at,field.stock);
  valid(values.every((x,i)=>x>0 && x===field.values[i]));
  return values.at(-1);
}
