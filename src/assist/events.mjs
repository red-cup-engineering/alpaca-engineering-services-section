import {unit} from '@red-cup-engineering/financial-brokerage-engine/experiment';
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

// Hypotheses about generator margins, utility demand and rate exposure,
// retail spending and household fuel costs. Bind issuer and ticker together.
const exposure={
  Texas:[[1692819,'VST'],[1013871,'NRG']],NewYork:[[1047862,'ED']],
  Rates:[[1047862,'ED']],Fuel:[[6201,'AAL'],[27904,'DAL']],
  Jobs:[[104169,'WMT']],Inflation:[[27419,'TGT']]
};

export function stockExposure(asset,catalog) {
  for(const [cik,symbol] of exposure[asset]) {
    const candidates=catalog.rows.filter(r=>r.cik===cik || r.symbol===symbol);
    const r=candidates[0];
    if(candidates.length===1 && r.cik===cik && r.symbol===symbol && r.identity)
      return {asset,cik,symbol,rule:r.identity,stock:true};
  }
}

export function alpacaEvents(feed,lots) {
  return {
    async select(asset,read,release,catalog) {
      if(release) return stockExposure(asset,catalog);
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
