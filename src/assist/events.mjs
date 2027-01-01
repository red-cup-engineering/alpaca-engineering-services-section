import {unit} from '@red-cup-engineering/financial-brokerage-engine/experiment';
import {exchanges} from './daily-stocks.mjs';
import {announcements,filingEvents} from './information.mjs';
import {getQuote,regularWindow} from './issuer-pricing.mjs';

// Sweep sizes in hundred-millionths of a coin. Round debits up and
// credits down to millionths of a dollar per configured lot.
function sweep(levels,lot,count,buy) {
  const target=BigInt(Math.round(lot*1e8))*BigInt(count);
  let left=target,total=0n,last=buy?0:Infinity;
  for(const {p,s} of levels) {
    if(!(Number.isFinite(p) && Number.isFinite(s) && p>0 && s>0 && (buy?p>last:p<last))) return;
    const size=BigInt(Math.floor(Math.min(s,lot*count)*1e8));
    const take=size<left?size:left;
    const price=BigInt((buy?Math.ceil:Math.floor)(p*unit));
    total+=take*price;
    left-=take;
    last=p;
    if(!left) {
      const divisor=100000000n*BigInt(count);
      return {average:Number((total+(buy?divisor-1n:0n))/divisor),worst:Math.ceil(p*unit*lot)};
    }
  }
}

function costs(bid,ask,worst,rate) {
  if([bid,ask,worst].every(Number.isSafeInteger) && bid>0 && bid<ask && ask<=worst)
    return {bid,ask,worst,entryFee:Math.ceil(ask*rate),exitFee:Math.ceil(bid*rate)};
}

export function cryptoDepth(b,lot) {
  function quote(count) {
    const a=sweep(b.a,lot,count,true),d=sweep(b.b,lot,count,false);
    if(a && d) return costs(d.average,a.average,a.worst,.0025);
  }
  const one=quote(1);
  if(one) return {buy:{...one,large:quote(10)}};
}

// Reuse the same listing and fund identity join as the scheduled issuer study.
export function stockUniverse(catalog,state,at) {
  const sectors=new Map(state.daily?.sectors);
  const issuers=new Map(),listings=new Map();
  for(const r of catalog.rows) {
    issuers.set(r.cik,issuers.has(r.cik)?null:r);
    listings.set(r.symbol,listings.has(r.symbol)?null:r);
  }
  const documents=new Map();
  for(const q of state.investigations?.pending??[]) {
    const d=q.document;
    if(!d?.source || !(d.received<=at)) continue;
    documents.set(q.cik,(d.drivers??[]).map(p=>({text:[p.name,p.channel,p.quote].join(' '),source:d.source})));
  }
  for(const edge of state.investigations?.network?.links??[]) {
    if(!edge.source || !edge.quote || !(edge.traced<=at)) continue;
    for(const cik of [edge.owner,edge.cik]) {
      const claims=documents.get(cik)??[];
      claims.push({source:edge.source,text:edge.quote});
      documents.set(cik,claims);
    }
  }
  const result=[];
  const panel=state.daily?.issuers;
  if(!panel || panel.received>at || at-panel.received>5*86400000) return result;
  for(const [key,price] of panel.study.previous) {
    const [identity,figi,symbol,mic]=key.split('/');
    const r=listings.get(symbol);
    if(!r || issuers.get(r.cik)!==r || !identity || identity!==r.identity || !(r.observedAt<=at) ||
      exchanges[mic]!==r.exchange || !/^[A-Z][A-Z.]{0,5}$/u.test(symbol)) continue;
    const sector=sectors.get([figi,symbol,mic].join('/'));
    if(!sector || !(price>0)) continue;
    result.push({symbol,key,rule:identity,cik:r.cik,previous:price*10000,sector,
      subject:r.name,passages:documents.get(r.cik)??[]});
  }
  return result;
}

export function alpacaEvents(feed,lots) {
  return {
    universe:stockUniverse,
    changes(candidates,liquidity) {
      const rules=new Map(candidates.map(r=>[r.symbol,r.rule]));
      return liquidity.filter(q=>q.session==='regular' && rules.has(q.key))
        .map(q=>[rules.get(q.key),q.at,300000,q.bps]);
    },
    async select(asset,read,candidate) {
      if(candidate) {
        const {symbol,rule,cik,previous}=candidate;
        return {asset,symbol,rule,cik,previous,stock:true};
      }
      const symbol=asset+'/USD',lot=lots[asset];
      return {asset,symbol,rule:symbol+':'+lot,lot};
    },
    async book(target,read) {
      const {symbol,rule,lot}=target;
      if(target.asset==='stocks' || target.stock) {
        let sent;
        const q=await getQuote(async url=>{
          const page=await read(url);
          sent=page.sent;
          return page;
        },symbol,rule);
        // Nasdaq supplies a minute trade clock, not an exchange quote timestamp.
        if(!q?.quoted || q.at-q.traded>90000) return;
        const one=costs(q.bid,q.ask,q.ask,.0001);
        if(one) return {sent,at:q.at,time:q.at,tradeMinute:q.traded,rule,
          sides:{buy:{...one,large:Math.min(q.buySize,q.sellSize)>=10?one:undefined}}};
        return;
      }
      const {sent,at,data}=await read(feed+'/v1beta3/crypto/us/latest/orderbooks?symbols='+symbol);
      const b=data.orderbooks?.[symbol];
      if(!b) return;
      const sides=cryptoDepth(b,lot),time=Date.parse(b.t);
      if(sides && time<=at && at-time<10000) return {sent,at,time,rule,sides};
    },
    regularWindow,
    async filings(catalog,read) {
      const page=await read(announcements,true);
      return filingEvents(page,catalog).filter(p=>page.at-p.event<=300000)
        .sort((a,b)=>b.event-a.event);
    }
  };
}
