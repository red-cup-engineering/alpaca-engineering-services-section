import { createHash } from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest('hex');
const time = value => {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new TypeError('invalid-bar-clock');
  return Date.parse(value);
};
function daily(row, start, end, prior, availableAt, source) {
  const t = time(row.t);
  const { o: open, h: high, l: low, c: close, v: volume, vw: vwap, n: tradeCount } = row;
  if (t < start || t > end || t <= prior || ![open, high, low, close, vwap].every(n => Number.isFinite(n) && n > 0)
      || low > Math.min(open, close) || high < Math.max(open, close)
      || !Number.isSafeInteger(volume) || volume < 0 || !Number.isSafeInteger(tradeCount) || tradeCount < 0)
    throw new TypeError('invalid-or-unordered-daily-bar');
  return Object.freeze({ at: new Date(t).toISOString(), availableAt, source, open, high, low, close, volume, tradeCount, vwap });
}

// Daily bar timestamps are interval labels. A backfill is only known at receipt.
// Never substitute the start of the session for publication or receipt time.
export function createAlpacaHistoricalBarsService({ APCA_API_KEY_ID: key, APCA_API_SECRET_KEY: secret }, {
  fetchImpl = fetch, recordObservation, now = () => new Date().toISOString(),
} = {}) {
  if (![key, secret].every(v => typeof v === 'string' && v.trim()) || typeof recordObservation !== 'function')
    throw new TypeError('account-data-access-required');
  async function readDailyBars({ symbols, start, end = now(), feed = 'iex', adjustment = 'raw' }) {
    const from = time(start), until = time(end), started = time(now());
    if (from >= until || until > started || !['iex','sip'].includes(feed) || adjustment !== 'raw'
        || !Array.isArray(symbols) || !symbols.length || symbols.length > 100
        || symbols.some(s => !/^[A-Z][A-Z.-]{0,9}$/u.test(s))) throw new TypeError('invalid-stock-window');
    const universe = [...new Set(symbols)].sort();
    const bars = Object.fromEntries(universe.map(s => [s, []]));
    const url = new URL('https://data.alpaca.markets/v2/stocks/bars');
    url.search = new URLSearchParams({ symbols: universe.join(','), start, end, feed, adjustment,
      timeframe: '1Day', sort: 'asc', limit: '10000' });
    const tokens = new Set(), pages = [];
    let priorTime = started;
    for (;;) {
      if (pages.length >= 100) throw new RangeError('bar-page-budget-exhausted');
      const response = await fetchImpl(new URL(url), { method: 'GET', redirect: 'error',
        headers: { 'APCA-API-KEY-ID': key, 'APCA-API-SECRET-KEY': secret } });
      if (!response.ok) throw new Error('bar-read-refused-' + response.status);
      const bytes = Buffer.from(await response.arrayBuffer());
      const availableAt = now(), source = digest(bytes);
      if (bytes.length > 8_000_000 || time(availableAt) < priorTime) throw new TypeError('bar-page-invalid');
      priorTime = time(availableAt);
      const page = JSON.parse(bytes);
      if (!page.bars || typeof page.bars !== 'object' || Array.isArray(page.bars)) throw new TypeError('bar-page-invalid');
      for (const [symbol, rows] of Object.entries(page.bars)) {
        const series = bars[symbol];
        if (!Object.hasOwn(bars, symbol) || !Array.isArray(rows)) throw new TypeError('unexpected-bar-symbol');
        for (const row of rows) series.push(daily(row, from, until, series.length ? Date.parse(series.at(-1).at) : -Infinity, availableAt, source));
      }
      pages.push({ source, availableAt, requestId: response.headers.get('x-request-id'), bytes: bytes.toString('base64') });
      const token = page.next_page_token;
      if (token == null || token === '') break;
      if (typeof token !== 'string' || token.length > 4096 || tokens.has(token)) throw new TypeError('invalid-bar-cursor');
      tokens.add(token);
      url.searchParams.set('page_token', token);
    }
    if (universe.some(s => !bars[s].length)) throw new TypeError('incomplete-bar-universe');
    const manifest = { symbols: universe, start, end, feed, adjustment, pages: pages.map(({bytes, ...meta}) => meta) };
    const receipt = { ...manifest, id: digest(JSON.stringify(manifest)), bars, observedAt: pages.at(-1).availableAt,
      type: 'AlpacaHistoricalBarsObservation', version: 3, orderEffect: false };
    const book = await recordObservation({ type: 'alpaca-historical-bars-observed', value: receipt,
      sourcePages: pages, recordedAt: receipt.observedAt });
    if (!book?.id && !book?.graph && !book?.recordReceipt) throw new TypeError('missing-bar-receipt');
    return { ...receipt, independentBooksReceipt: book };
  }
  return { readDailyBars };
}
