import disclosureStudy from './research/quarterly-marks.json' with { type: 'json' };
import { accountFeed } from './account-feed.mjs';
import { paperOrders } from './paper-orders.mjs';
import { equityStudy } from './equity-study.mjs';
import { alpacaMarkets } from './markets.mjs';
import { observeConnectedAlpaca, alpacaReadScopes } from '@red-cup-engineering/alpaca-engine/principal-account-read';

const amount = value => {
  if (typeof value !== 'string' || !/^-?\d+(\.\d+)?$/u.test(value) || !Number.isFinite(Number(value)))
    throw new TypeError('Expected Alpaca decimal text');
  return value;
};

function remaining(order) {
  if (order.qty == null) return 'Notional $' + amount(order.notional);
  const qty = amount(order.qty), filled = amount(order.filled_qty);
  const scale = Math.max(...[qty, filled].map(v => v.split('.')[1]?.length ?? 0));
  const units = v => BigInt(v.split('.')[0] + (v.split('.')[1] ?? '').padEnd(scale, '0'));
  const delta = units(qty) - units(filled);
  if (delta < 0n) throw new TypeError('Invalid remaining quantity');
  const result = delta.toString().padStart(scale + 1, '0');
  return scale ? result.slice(0, -scale) + '.' + result.slice(-scale) : result;
}

export const alpaca = {
  dataAccess({ ALPACA_DATA_KEY_ID:key, ALPACA_DATA_SECRET_KEY:secret }) {
    return { feeds:{ intraday:true,usBars:true, equities:Boolean(key && secret) }, headers(url) {
      if (url.origin!=='https://data.alpaca.markets' || !url.pathname.startsWith('/v2/stocks/')) return;
      if (!key || !secret) throw Error('missing-deployment-feed');
      return { 'APCA-API-KEY-ID':key, 'APCA-API-SECRET-KEY':secret };
    } };
  },
  market: alpacaMarkets, stream: 'stocks', discoveryMaxAge: 36 * 3600000,
  accountKey: () => null,
  studyLabel: 'Intraday equities', portfolioLabel: 'equities',
  orderNotice: 'A failed exit can leave a paper position open. The broker loss check excludes unreported fees.',
  coverage: { listed:'Listed issuers', comparable:'Comparable reports', eligible:'Eligible issuers' },
  id: 'alpaca', accountFeed, disclosureStudy, study: equityStudy, sandbox: paperOrders, sandboxEnvironment: 'paper', name: 'Alpaca', scopes: alpacaReadScopes,
  origins: ['https://paper-api.alpaca.markets', 'https://api.alpaca.markets'],
  help: 'https://docs.alpaca.markets/us/docs/authentication',
  hint: 'Use the Trading API key pair for the selected account. Paper and live accounts have different keys.',
  fields: [
    { name: 'environment', label: 'Account environment', options: ['paper', 'live'] },
    { name: 'apiKeyId', label: 'API key ID' },
    { name: 'apiSecret', label: 'Secret key', type: 'password' },
  ],
  parse({ environment, apiKeyId, apiSecret }) {
    if (!['live', 'paper'].includes(environment) || ![apiKeyId, apiSecret].every(v =>
      typeof v === 'string' && /^[!-~]{8,128}$/u.test(v))) throw new TypeError('Invalid Trading API key pair');
    return { environment, apiKeyId, apiSecret };
  },
  async read(context) {
    const { account, positions, orders, fills } = await observeConnectedAlpaca(context);
    if (account.currency !== 'USD') throw new TypeError('Expected USD account');
    const alerts = [];
    if (account.trading_blocked || account.account_blocked || account.trade_suspended_by_user)
      alerts.push('Alpaca reports a restriction on trading or account access.');
    if (account.status !== 'ACTIVE') alerts.push('Account status · ' + account.status);
    if (Number(account.cash) < 0) alerts.push('Negative cash balance. Check margin and unsettled activity.');
    if (Number(account.maintenance_margin) > 0 && Number(account.equity) <= Number(account.maintenance_margin))
      alerts.push('Equity is at or below maintenance margin. Review your account with Alpaca.');
    return {
      environment: context.secret.environment, account: account.id, label: 'Account ending ' + account.id.slice(-4),
      cash: amount(account.cash), value: amount(account.equity), valueLabel: 'Equity', positionLabel: 'Market value USD',
      pnlLabel: 'Unrealized USD', alerts, partial: orders.length >= 500, moreOrders: orders.length >= 500, moreFills: fills.length >= 100,
      coverage: 'All returned positions, up to 500 open orders and the latest 100 fills. Fees are unavailable in this reading.',
      positions: positions.map(p => ({ id: p.asset_id ?? p.symbol, symbol: p.symbol, qty: amount(p.qty),
        value: p.market_value, pnl: p.unrealized_pl })),
      orders: orders.map(o => ({ id: o.id, symbol: o.symbol, side: o.side, status: o.status, price: o.limit_price,
        qty: remaining(o) })),
      fills: fills.map(f => ({ id: f.id, order: f.order_id, symbol: f.symbol, side: f.side,
        at: f.transaction_time, qty: amount(f.qty), price: amount(f.price) })),
    };
  },
};
