// New observations come from the most recently published daily index.
// Purchase and sale prices can be weighted averages or private transactions.
// They cannot be used as quote or fill evidence.
const archives = 'https://www.sec.gov/Archives/';
const hour = 3600000, day = 24*hour;
const valid = ok=>{if(!ok) throw Error('invalid-filing');};
const decimal = value=>/^\d+(\.\d+)?$/u.test(value) && Number.isFinite(Number(value)) && Number(value)>0;
function field(xml,name) {
  const values = xml.split('<'+name+'>');
  if (values.length!==2) return '';
  const closing = '</'+name+'>';
  return values[1].includes(closing) ? values[1].split(closing)[0].trim() : '';
}
export function transactions(text,issuer,filingDate) {
  const root = field(text,'ownershipDocument');
  const company = field(root,'issuer');
  valid(field(root,'documentType')==='4' && Number(field(company,'issuerCik'))===issuer.cik);
  if (field(company,'issuerTradingSymbol')!==issuer.symbol) return [];
  const accepted = text.match(/<ACCEPTANCE-DATETIME>(\d{14})/u)?.[1];
  valid(accepted && accepted.slice(0,8)<=filingDate);
  const result = [];
  for (const match of root.matchAll(/<nonDerivativeTransaction>([\s\S]*?)<\/nonDerivativeTransaction>/gu)) {
    const value = tag=>field(field(match[1],tag),'value');
    const code = field(match[1],'transactionCode');
    if (!['P','S'].includes(code) || !/\b(common (stock|shares)|ordinary shares)\b/iu.test(value('securityTitle'))) continue;
    const price = value('transactionPricePerShare'), quantity = value('transactionShares');
    const traded = value('transactionDate');
    if (!decimal(price) || !decimal(quantity) || !/^\d{4}-\d{2}-\d{2}$/u.test(traded) ||
        traded.replaceAll('-','')>accepted.slice(0,8) ||
        value('transactionAcquiredDisposedCode')!==(code==='P'?'A':'D')) continue;
    result.push({ code,traded,acceptedET:accepted,price,quantity });
  }
  return result;
}

export function filingQueue(index,date,issuers) {
  const queue = new Map();
  for (const line of index.split(/\r?\n/u)) {
    const [cik,,form,day,path] = line.split('|');
    if (day!==date || form!=='4' || !issuers.has(Number(cik))) continue;
    const match = path?.match(/^edgar\/data\/(\d+)\/(\d{10}-\d{2}-\d{6})\.txt$/u);
    if (match && match[1]===cik) queue.set(match[2],{ cik:Number(cik),path });
  }
  return [...queue.values()];
}

export function scoreFilings(frozen,issuers) {
  const residuals={ P:[],S:[] };
  let missing=0;
  for (const f of frozen) {
    const row=issuers.get(f.cik);
    if (!row || row.tag!==f.tag || row.symbol!==f.symbol || row.exchange!==f.exchange ||
        row.periodEnd<=f.observed || Math.abs((row.periodEnd-f.periodEnd)/day-91)>15) {
      missing++;
      continue;
    }
    residuals[f.code].push(row.change-f.forecast);
  }
  const summarize = values=>({ count:values.length,
    mean:values.length ? values.reduce((a,b)=>a+b,0)/values.length : null });
  const purchases=summarize(residuals.P),sales=summarize(residuals.S);
  return { purchases,sales,missing,verdict:Math.min(purchases.count,sales.count)<20 || missing>frozen.length*0.3 ?
    'Insufficient coverage' : purchases.mean>sales.mean ? 'Check on later issuers' : 'No positive separation' };
}

async function latest(at,read) {
  const today = new Date(at), year=today.getUTCFullYear(), quarter=Math.floor(today.getUTCMonth()/3);
  for (const q of [year*4+quarter,year*4+quarter-1]) {
    const root = archives+'edgar/daily-index/'+Math.floor(q/4)+'/QTR'+(q%4+1)+'/';
    // A new quarter's directory can be unavailable until its first
    // business day. Continue to the previous published directory.
    let listing;
    try {listing=await read(root+'index.json');} catch {continue;}
    const file = listing.data.directory.item.map(r=>r.name).filter(n=>/^master\.\d{8}\.idx$/u.test(n)).sort().at(-1);
    if (file) return { date:file.slice(7,15),url:root+file };
  }
  throw Error('no-daily-index');
}

export async function insiderFilings(previous,catalog,at,read) {
  const state=structuredClone(previous ?? { queue:[],frozen:[],recent:[],next:0 });
  const issuers=new Map(catalog.rows.map(row=>[row.cik,row]));
  const period=catalog.periods.at(-1);
  if (state.period && state.period!==period) {
    state.last={ period:state.period,...scoreFilings(state.frozen,issuers) };
    state.frozen=[];
  }
  state.period=period;
  state.notices=[];
  if (state.next>at && !(state.status==='Daily index unavailable' && !state.checkedPrevious)) return state;
  state.checkedPrevious=true;
  try {
    if (!state.queue.length) {
      const { date,url }=await latest(at,read);
      if (date===state.date) return { ...state,next:at+4*hour,status:'Awaiting next daily index' };
      const page=await read(url,'bytes');
      const queue=filingQueue(page.data.toString('latin1'),date,issuers);
      Object.assign(state,{ date,index:page.id,queue,matched:queue.length,failed:0,read:0,transactions:0 });
    }
    for (const task of state.queue.splice(0,8)) {
      const issuer=issuers.get(task.cik);
      try {
        valid(issuer);
        const source=await read(archives+task.path,'bytes');
        const entries=transactions(source.data.toString('utf8'),issuer,state.date);
        if(entries.length && entries.every(e=>e.code===entries[0].code)) {
          state.notices.push({cik:issuer.cik,symbol:issuer.symbol,code:entries[0].code,accepted:entries[0].acceptedET,
            observed:source.at,source:source.id,accession:task.path.split('/').pop().replace('.txt','')});
        }
        state.read++;
        state.transactions+=entries.length;
        const { cik,symbol,exchange,forecast,tag,periodEnd }=issuer;
        for (const entry of entries) state.recent.unshift({ ...entry,cik,symbol,observed:source.at,source:source.id });
        state.recent.length=Math.min(12,state.recent.length);
        if (entries.length && entries.every(e=>e.code===entries[0].code) && periodEnd+106*day>source.at &&
            !state.frozen.some(f=>f.cik===cik)) {
          state.frozen.push({ cik,symbol,exchange,forecast,tag,periodEnd,code:entries[0].code,
            observed:source.at,source:source.id });
        }
      } catch {
        if (!task.retried) state.queue.push({...task,retried:true});
        else state.failed++;
      }
    }
    state.next=at+(state.queue.length ? 300000 : 4*hour);
    state.status=state.queue.length ? 'Continue filing batch' : 'Awaiting next daily index';
    return state;
  } catch {
    return { ...state,status:'Daily index unavailable',next:at+hour };
  }
}
export function filingReport(state) {
  if (!state) return;
  const { queue,frozen,notices,checkedPrevious,...report }=state;
  return { ...report,remaining:queue.length,issuers:frozen.length,
    purchases:frozen.filter(f=>f.code==='P').length,sales:frozen.filter(f=>f.code==='S').length };
}
