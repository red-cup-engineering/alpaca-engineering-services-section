import {reports,driverPanel} from './filing-history.mjs';

export const secOrigin='https://data.sec.gov';
export const directoryOrigin='https://www.sec.gov';
export const factsUrl=cik=>secOrigin+'/api/xbrl/companyfacts/CIK'+String(cik).padStart(10,'0')+'.json';

// A concept supplies a possible transmission channel. Its sign, lag,
// magnitude, competitor and usefulness are empirical questions.
const channels=[
  [/Receivable/u,'collections','customer payments','billing timing or credit risk'],
  [/Inventory|Inventories/u,'stockpiling','inventory','production ahead of sales or unsold stock'],
  [/DeferredRevenue|ContractWithCustomerLiability|ContractLiability/u,'prepayments','bookings','advance orders or delays in delivery'],
  [/Payable/u,'purchasing','suppliers','supply commitments or delayed payments'],
  [/PropertyPlantAndEquipment|ConstructionInProgress/u,'capacity','capacity','expansion or underused facilities'],
  [/Goodwill|IntangibleAssets/u,'acquisitions','acquisition','purchased growth or integration costs'],
  [/Debt|Borrowings/u,'financing','debt','funded expansion or debt service pressure'],
  [/CashAndCash|ShortTermInvestments/u,'liquidity','cash flow','financial flexibility or precautionary saving'],
  [/Employee|Compensation/u,'staffing','hiring','hiring for demand or rising labor costs']
];

export function fiscal(row) {
  const q=row?.fp==='FY'?4:Number(row?.fp?.match(/^Q([123])$/u)?.[1]);
  if(q && Number.isInteger(row.fy) && row.fy>=1990) return row.fy*4+q-1;
}

// Some 10-K facts carry the year in which the fiscal year began.
// Only infer the annual boundary from a consecutive Q1, Q2, Q3 chain.
function sequence(rows) {
  const r=rows.at(-1);
  if(r?.form!=='10-K') return fiscal(r);
  const before=rows.slice(-4,-1),q3=fiscal(before[2]);
  if(before.length!==3 || q3%4!==2 || before.some((v,i)=>fiscal(v)!==q3-2+i ||
    Math.abs((r.at-v.at)/86400000-(3-i)*91)>13)) return;
  return q3+1;
}

export function issuerEvidence(page,cik) {
  const history=reports(page,cik),latest=history.at(-1),period=sequence(history);
  if(!period || history.length<15 || page.at-latest.available>155*86400000) return;
  const yearAgo=history.at(-4);
  for(let i=1;i<=3;i++) {
    if(sequence(history.slice(0,-i))!==period-i ||
      Math.abs((latest.at-history.at(-1-i).at)/86400000-i*91)>13) return;
  }
  const measures=[];
  for(const [tag,field] of Object.entries(page.data.facts['us-gaap'])) {
    const channel=channels.find(([pattern])=>pattern.test(tag));
    if(!channel || !/^[a-zA-Z]{2,130}$/u.test(tag) || !Array.isArray(field.units?.USD)) continue;
    const rows=driverPanel(field.units.USD,history,page.at);
    if(rows.length<14 || rows.at(-1).at!==latest.at) continue;
    const [,name,query,reason]=channel;
    measures.push({tag,name,query,reason,rows:rows.slice(-25)});
  }
  return {cik,issuer:page.data.entityName,source:page.id,received:page.at,latest,history:history.slice(-25).map(({id,at,available,growth})=>({id,at,available,growth})),period:period+1,
    base:yearAgo.sales,baseId:yearAgo.id,measures};
}

export function subsequentFiling(page,q) {
  const rows=reports(page,q.cik);
  const ref=rows.find(r=>r.id===q.filing);
  const next=rows.find(r=>r.at>q.end);
  if(!next) return;
  if(!ref || ref.growth!==q.baseline || next.base!==q.baseId || next.available<=q.at ||
    sequence(rows.slice(0,rows.indexOf(next)+1))!==q.period || next.at-q.end<65*86400000 || next.at-q.end>115*86400000)
    return {invalid:true};
  return {sales:next.sales,filing:next.id,published:next.available};
}
