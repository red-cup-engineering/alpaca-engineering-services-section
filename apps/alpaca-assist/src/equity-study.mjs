import { issuerArchive, issuerEvents, issuerSources } from './issuer-filings.mjs';
import { unit } from '@red-cup-engineering/financial-brokerage-engine/experiment';

// A prospective, fixed universe experiment. Delisted and halted names stay
// in the coverage checks. No retrospective substitution of successful names.
const names = Object.keys(issuerArchive.spec.issuers);
const symbols = [...names, 'SPY'].join(',');
const spec = {
  kind: 'equity', version: 2, issuerSource: issuerArchive.spec, title: 'Intraday reversal · US equities', names, minutes: 30,
  selection: 'first eligible sample after 10:00 New York, largest opening lag versus SPY',
  benchmark: 'SPY', feed: 'iex', forecastUnit: 'net excess return', minimumEdge: 0.001,
  features: ['intercept', 'relative move', 'market move', 'spread', 'imbalance', 'news count', '8-K or amendment in 72h', 'item 2.02 in 72h'],
};
const data = 'https://data.alpaca.markets';
const live = 'https://api.alpaca.markets', paper = 'https://paper-api.alpaca.markets';
const auth = ({ apiKeyId, apiSecret }) => ({ 'APCA-API-KEY-ID': apiKeyId, 'APCA-API-SECRET-KEY': apiSecret });
const requireData = ok => { if (!ok) throw new Error('invalid-equity-observation'); };
const positive = n => Number.isFinite(n) && n > 0;
const iso = ms => new Date(ms).toISOString();
export function book(symbol, q) {
  requireData(positive(q?.ap) && positive(q.bp) && positive(q.as) && positive(q.bs));
  // One share. One basis point each way is a stress assumption in addition
  // to crossing the observed IEX spread, not a broker fee quotation.
  return { symbol, time: Date.parse(q.t), ask: Math.round(q.ap * unit), bid: Math.round(q.bp * unit),
    bidSize: q.bs, askSize: q.as, fee: Math.ceil(q.ap * unit / 10000) };
}

async function collect({ read, startedAt, pending, lastGroup, environment }) {
  requireData(['paper','live'].includes(environment));
  const broker = environment === 'paper' ? paper : live;
  const { value: clock } = await read(broker + '/v2/clock');
  requireData(Math.abs(Date.parse(clock.timestamp) - startedAt) < 60000);
  if (clock.is_open !== true) return { skip: 'Outside regular session' };
  const group = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' }).format(startedAt);
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit' }).format(startedAt));
  if (pending?.entry && startedAt < pending.exitAt) return { skip: 'Holding through forecast window' };
  if (pending && group !== pending.group) return { skip: 'Session gap · manual reconciliation required' };
  if (!pending && (lastGroup === group || hour !== 10 || Date.parse(clock.next_close) < startedAt + 3600000))
    return { skip: 'Waiting for next 10 AM session sample' };
  let selected = pending?.symbol, relative, benchmarkMove, issuer, articles = 0;
  if (!pending) {
    const { value: snapshots } = await read(data + '/v2/stocks/snapshots?symbols=' + symbols + '&feed=' + spec.feed);
    const move = symbol => {
      const bar = snapshots[symbol]?.dailyBar;
      requireData(positive(bar?.o) && positive(bar.c) && Date.parse(bar.t) <= startedAt && bar.t.slice(0, 10) === group);
      return bar.c / bar.o - 1;
    };
    benchmarkMove = move('SPY');
    const candidates = names.map(symbol => ({ symbol, move: move(symbol) - benchmarkMove }));
    candidates.sort((a,b) => a.move - b.move || a.symbol.localeCompare(b.symbol));
    selected = candidates[0].symbol;
    relative = candidates[0].move;
    const { value: asset } = await read(broker + '/v2/assets/' + selected);
    requireData(asset.symbol === selected && asset.status === 'active' && asset.tradable === true && asset.class === 'us_equity');
    const query = new URLSearchParams({ symbols: selected, start: iso(startedAt - 3600000), end: iso(startedAt), limit: '50' });
    const { value } = await read(data + '/v1beta1/news?' + query);
    requireData(Array.isArray(value.news) && !value.next_page_token);
    const ids = new Set();
    for (const item of value.news) {
      const published = Date.parse(item.created_at);
      requireData(item.id != null && item.symbols.includes(selected) && published >= startedAt - 3600000 &&
        published <= startedAt && Date.parse(item.updated_at) <= startedAt && Date.parse(item.updated_at) >= published);
      ids.add(item.id);
    }
    articles = ids.size;
    issuer = await issuerEvents(read, selected, startedAt);
  }
  const { value } = await read(data + '/v2/stocks/quotes/latest?symbols=' + selected + ',SPY&feed=' + spec.feed);
  const quote = book(selected, value.quotes[selected]), benchmark = book('SPY', value.quotes.SPY);
  requireData(Math.abs(quote.time - benchmark.time) < 30000);
  if (pending) return { quote, benchmark };
  const midpoint = (quote.ask + quote.bid) / 2;
  return { group, quote, benchmark, issuer, exitAt: startedAt + spec.minutes * 60000, prior: 0,
    x: [1, relative * 10, benchmarkMove * 10, 100 * (quote.ask - quote.bid) / midpoint,
      (quote.bidSize - quote.askSize) / (quote.bidSize + quote.askSize), articles / 10,
      Number(issuer.window.length > 0), Number(issuer.window.some(row => row.items.includes('2.02')))] };
}
export const equityStudy = { spec, collect, public: false, ...issuerSources, origins: { ...issuerSources.origins, [data]: auth, [live]: auth, [paper]: auth } };
