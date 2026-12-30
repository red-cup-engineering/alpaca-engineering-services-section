import { unit } from '@red-cup-engineering/financial-brokerage-engine/experiment';
import { book } from './equity-study.mjs';

const paper = 'https://paper-api.alpaca.markets';
const data = 'https://data.alpaca.markets';
const guard = condition => { if (!condition) throw new Error('invalid-paper-evidence'); };
const money = value => {
  guard(typeof value === 'string' && /^\d+(?:\.\d+)?$/u.test(value));
  const micros = Math.round(Number(value) * unit);
  guard(Number.isSafeInteger(micros));
  return micros;
};

export function paperOrders({ secret, snapshot, current, fetchImpl = fetch }) {
  guard(secret.environment === 'paper' && snapshot.environment === 'paper');
  async function request(path, body) {
    await current();
    const response = await fetchImpl((path.startsWith('/v2/stocks/') ? data : paper) + path, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: { 'APCA-API-KEY-ID': secret.apiKeyId, 'APCA-API-SECRET-KEY': secret.apiSecret, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    if (response.status === 404 && path.startsWith('/v2/orders:')) return null;
    guard(response.ok);
    return response.json();
  }
  const eligible = (symbol, rule, horizon) => /^[A-Z]{1,5}$/u.test(symbol) && symbol !== 'SPY' &&
    typeof rule === 'string' && (horizon === 'stocks' ? /^[a-f0-9]{64}$/u.test(rule) :
      rule.startsWith(symbol + ':') && /^[A-Z]+:[1-9]\d*:[a-f0-9]{64}$/u.test(rule));
  async function preflight({ symbol, rule, quantity = 1, security, horizon }, side, owned) {
    guard(eligible(symbol, rule,horizon));
    const account = await request('/v2/account');
    guard(account.id === snapshot.account && account.currency === 'USD' && account.status === 'ACTIVE' &&
      account.trading_blocked === false && account.account_blocked === false && !account.trade_suspended_by_user);
    if (!(await request('/v2/clock')).is_open) return null;
    if (security || horizon === 'stocks') {
      const asset = await request('/v2/assets/'+symbol);
      guard(asset.status === 'active' && asset.tradable && asset.symbol === symbol && (!security || asset.id === security));
    }
    const positions = await request('/v2/positions');
    const orders = await request('/v2/orders?status=open&limit=500');
    guard(Array.isArray(orders) && !orders.length && Array.isArray(positions));
    const expected=owned ?? (side==='buy' ? {} : {[symbol]:quantity});
    guard(positions.length===Object.keys(expected).length &&
      new Set(positions.map(r=>r.symbol)).size===positions.length &&
      positions.every(r=>Object.hasOwn(expected,r.symbol) && Number(r.qty)===expected[r.symbol] &&
        Number(r.qty_available)===expected[r.symbol]) &&
      (side==='buy' ? !Object.hasOwn(expected,symbol) : expected[symbol]===quantity));
    const { quotes } = await request('/v2/stocks/quotes/latest?symbols=' + symbol + '&feed=iex');
    const q = book(symbol, quotes[symbol]);
    guard(q.ask > q.bid && q.bid > 0 && q.bidSize >= quantity && q.askSize >= quantity);
    return { price: side === 'buy' ? q.ask : Math.floor(q.bid / 10000) * 10000, at: q.time,
      cash: money(account.cash), available: money(account.buying_power) };
  }
  async function submit({ request: client, symbol, status, limit, rule, quantity = 1, horizon }) {
    guard(eligible(symbol, rule,horizon) && ['entry-unknown', 'exit-unknown'].includes(status));
    const side = status === 'entry-unknown' ? 'buy' : 'sell';
    const cents = Math.floor(limit / 10000);
    guard(Number.isSafeInteger(cents) && cents > 0);
    return request('/v2/orders', { client_order_id: client, symbol, qty: String(quantity), side, type: 'limit',
      limit_price: (cents / 100).toFixed(2), time_in_force: 'fok' });
  }
  async function lookup({ request: client, quantity = 1 }) {
    const row = await request('/v2/orders:by_client_order_id?client_order_id=' + encodeURIComponent(client));
    if (!row) return null;
    guard(row.id && row.type === 'limit' && Number(row.qty) === quantity && row.filled_qty != null);
    const status = row.status === 'filled' ? 'filled' :
      ['canceled','expired'].includes(row.status) ? 'cancelled' : row.status === 'rejected' ? 'rejected' : 'pending';
    return { client: row.client_order_id, id: row.id, symbol: row.symbol, side: row.side, status,
      quantity: Number(row.filled_qty), price: Number(row.filled_qty) > 0 ? money(row.filled_avg_price) : 0,
      fee: 0, feeReported: false };
  }
  return { environment: 'paper', preflight, submit, lookup };
}
