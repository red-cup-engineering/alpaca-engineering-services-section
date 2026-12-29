import { issuerEvents, issuerSources } from './issuer-filings.mjs';
import { unit } from '@red-cup-engineering/financial-brokerage-engine/experiment';

const spec = {
  kind: 'equity', version: 4, title: 'Intraday reversal · US equities', minutes: 30,
  selection: 'up to 32 largest sales with positive predicted margin change, first sample after 10:00 New York, largest opening lag versus SPY',
  benchmark: 'SPY', feed: 'iex', forecastUnit: 'net excess return', minimumEdge: 0.001,
  features: ['intercept', 'relative move', 'market move', 'spread', 'imbalance', 'news count', '8-K or amendment in 72h', 'item 2.02 in 72h', 'margin forecast', 'cited revision'],
};
const data = 'https://data.alpaca.markets';
const live = 'https://api.alpaca.markets', paper = 'https://paper-api.alpaca.markets';
export const auth = ({ apiKeyId, apiSecret }) => ({ 'APCA-API-KEY-ID': apiKeyId, 'APCA-API-SECRET-KEY': apiSecret });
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

async function collect({ read, startedAt, pending, lastGroup, environment, universe }) {
  requireData(['paper','live'].includes(environment));
  const broker = environment === 'paper' ? paper : live;
  const { value: clock } = await read(broker + '/v2/clock');
  requireData(Math.abs(Date.parse(clock.timestamp) - startedAt) < 60000);
  if (clock.is_open !== true) return { skip: 'Outside regular session' };
  const group = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' }).format(startedAt);
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit' }).format(startedAt));
  if (pending?.entry && startedAt < pending.exitAt) return { skip: 'Holding through forecast window' };
  if (pending && group !== pending.group) return { abandon:'Session ended without an executable mark' };
  if (!pending && (lastGroup === group || hour !== 10 || Date.parse(clock.next_close) < startedAt + 3600000))
    return { skip: 'Waiting for next 10 AM session sample' };
  let selected = pending?.symbol, relative, benchmarkMove, issuer, company, documents = [], articles = 0;
  if (pending) {
    const { value:asset } = await read(broker + '/v2/assets/' + selected);
    if (asset.symbol !== selected || asset.status !== 'active' || asset.tradable !== true ||
        (pending.security && asset.id !== pending.security) ||
        universe?.selection?.some(r => r.symbol === selected && !pending.rule.startsWith(selected + ':' + r.cik + ':')))
      return { abandon:'Security changed or no longer tradable' };
  }
  if (!pending) {
    if (!universe || universe.at > startedAt || startedAt - universe.at > 36 * 3600000)
      return { skip: 'Waiting for a current issuer panel' };
    const panel = universe.selection;
    requireData(Array.isArray(panel) && panel.length >= 3 && panel.length <= 32 &&
      panel.every(c => /^[A-Z]{1,5}$/u.test(c.symbol) && c.symbol !== 'SPY' && c.forecast > 0 && Number.isFinite(c.forecast)) &&
      new Set(panel.map(c => c.cik)).size === panel.length);
    const names = panel.map(c => c.symbol);
    requireData(new Set(names).size === names.length);
    const symbols = [...names, 'SPY'].join(',');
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
    company = { ...panel.find(c => c.symbol === selected), security:asset.id ?? null };
    const query = new URLSearchParams({ symbols: selected, start: iso(startedAt - 3600000), end: iso(startedAt), limit: '50' });
    const { value } = await read(data + '/v1beta1/news?' + query);
    requireData(Array.isArray(value.news) && !value.next_page_token);
    const ids = new Set();
    for (const item of value.news) {
      const published = Date.parse(item.created_at);
      requireData(item.id != null && item.symbols.includes(selected) && published >= startedAt - 3600000 &&
        published <= startedAt && Date.parse(item.updated_at) <= startedAt && Date.parse(item.updated_at) >= published);
      if (typeof item.headline === 'string' && documents.length < 4) documents.push(item.headline.slice(0,800));
      ids.add(item.id);
    }
    articles = ids.size;
    issuer = await issuerEvents(read, selected, startedAt, company.cik);
  }
  const { value } = await read(data + '/v2/stocks/quotes/latest?symbols=' + selected + ',SPY&feed=' + spec.feed);
  const quote = book(selected, value.quotes[selected]), benchmark = book('SPY', value.quotes.SPY);
  requireData(Math.abs(quote.time - benchmark.time) < 30000);
  if (pending) return { quote, benchmark, rule: pending.rule };
  const midpoint = (quote.ask + quote.bid) / 2;
  return { group, quote, benchmark, issuer, documents, security:company.security, rule: selected + ':' + company.cik + ':' + universe.id, exitAt: startedAt + spec.minutes * 60000, prior: 0,
    x: [1, relative * 10, benchmarkMove * 10, 100 * (quote.ask - quote.bid) / midpoint,
      (quote.bidSize - quote.askSize) / (quote.bidSize + quote.askSize), articles / 10,
      Number(issuer.window.length > 0), Number(issuer.window.some(row => row.items.includes('2.02'))), company.forecast,0] };
}
export const equityStudy = { spec, collect, public: false, ...issuerSources, origins: { ...issuerSources.origins, [data]: auth, [live]: auth, [paper]: auth } };
