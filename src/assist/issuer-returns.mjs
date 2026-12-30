// One observation per issuer, frozen before the first possible entry.
// Evaluate the direction of accounting changes separately from the
// return a long-only holder could have earned after publication.
import { digest } from '@red-cup-engineering/financial-brokerage-engine/experiment';
const day = 86400000;
const date = at => new Date(at).toISOString().slice(0,10);
const mean = values => values.length ? values.reduce((sum,x) => sum+x,0)/values.length : null;

export function freezeIssuers(catalog,at) {
  const candidates = catalog.rows.filter(r => r.observedAt <= at && r.identity && r.filing &&
    r.symbol !== 'SPY' && /^[A-Z]{1,5}$/u.test(r.symbol) && Number.isFinite(r.forecast));
  const names = [...new Set([...candidates.slice(0,32),...candidates.slice(-32)])]
    .map(({ cik,symbol,identity,filing,forecast }) => ({ cik,symbol,identity,filing,forecast }));
  if (!names.length) return null;
  const cohort = { at, names, earliest:date(at+day), end:date(at+8*day), costBps:2, benchmark:'SPY' };
  return { ...cohort,id:digest(cohort) };
}

export function scoreIssuers(cohort, catalog, bars, received) {
  if (received <= Date.parse(cohort.end) || !Array.isArray(bars?.SPY)) throw Error('incomplete-return-panel');
  function index(rows) {
    const result = new Map();
    for (const { t,o,c } of rows ?? []) {
      const time = Date.parse(t);
      if (!Number.isFinite(time) || time <= cohort.at || time >= received ||
          !(Number.isFinite(o) && Number.isFinite(c) && o>0 && c>0) || result.has(date(time)))
        throw Error('invalid-adjusted-bar');
      result.set(date(time),{ o,c });
    }
    return result;
  }
  const reference = index(bars.SPY);
  const dates = [...reference.keys()].filter(d => d >= cohort.earliest && d < cohort.end).sort();
  if (dates.length < 2) throw Error('incomplete-return-panel');
  const [start,end] = dates;
  const net = panel => panel.get(end).c / panel.get(start).o - 1 - cohort.costBps/10000;
  const spy = net(reference);
  const current = new Map(catalog.rows.map(r => [r.symbol,r]));
  const rows = cohort.names.map(({ symbol,identity,forecast }) => {
    if (current.get(symbol)?.identity !== identity)
      return { symbol,gap:'Listing changed or disappeared' };
    const panel = index(bars[symbol]);
    if (!panel.has(start) || !panel.has(end)) return { symbol,gap:'Missing session or suspended listing' };
    const realized = net(panel);
    return { symbol,forecast,realized,excess:realized-spy };
  });
  const valid = rows.filter(r => !r.gap);
  const positive = valid.filter(r => r.forecast > 0);
  return { cohort:cohort.id, received,start,end,spy,rows,missing:rows.length-valid.length,
    selected:positive.length, excess:mean(positive.map(r => r.excess)), universe:mean(valid.map(r => r.excess)),
    status:valid.length === rows.length ? 'Measured' : 'Incomplete' };
}

export async function issuerReturns(previous,catalog,at,read) {
  const cohort = previous?.cohort ?? freezeIssuers(catalog,at);
  if (!cohort) return null;
  if (at < Date.parse(cohort.end)+day || previous?.retryAt > at)
    return { ...previous,cohort };
  const query = new URLSearchParams({ symbols:['SPY',...cohort.names.map(r => r.symbol)].join(','),
    start:cohort.earliest,end:cohort.end,adjustment:'all',asof:'-',timeframe:'1Day',feed:'iex',limit:'1000' });
  try {
    const page = await read('https://data.alpaca.markets/v2/stocks/bars?'+query);
    if (page.data.next_page_token) throw Error('incomplete-return-panel');
    const outcome = scoreIssuers(cohort,catalog,page.data.bars,page.at);
    return { cohort:freezeIssuers(catalog,page.at), last:outcome };
  } catch {
    const failures = (previous?.failures ?? 0)+1;
    if (failures >= 8) return { cohort:freezeIssuers(catalog,at),
      last:{ cohort:cohort.id,received:at,status:'Feed unavailable',missing:cohort.names.length } };
    return { ...previous,cohort,failures,retryAt:at + 3600000 };
  }
}
