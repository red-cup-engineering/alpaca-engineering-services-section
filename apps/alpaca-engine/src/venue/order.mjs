import { sha256Hex } from "@red-cup-engineering/semiotic-content-address-system";
import { fundedLongQuote } from '@red-cup-engineering/mandate-portfolio-allocation-service/market-game';

/** Stable across retries and shared by execution and credential custody. */
export function alpacaClientOrderId(mode, contractId, intentId) {
  if (!['paper', 'live'].includes(mode) || ![contractId, intentId].every(value => typeof value === 'string' && value.trim())) {
    throw new TypeError('alpaca-mode-contract-and-intent-required');
  }
  return `${mode}-${sha256Hex(`${contractId}:${intentId}`).slice(0, 48)}`;
}

/** The exact broker body authorized by an intent, including its funded limit. */
export function alpacaOrderForIntent({ mode, contract, intent, now }) {
  const clientOrderId = alpacaClientOrderId(mode, contract.id, intent.id);
  const base = { symbol: intent.symbol, side: intent.side, time_in_force: 'day', client_order_id: clientOrderId };
  if (!intent.marketDecision) return { ...base, notional: intent.notional, type: 'market' };
  const quote = fundedLongQuote(intent.marketDecision, {
    contract, symbol: intent.symbol, side: intent.side, notional: intent.notional, at: now,
  });
  const units = Math.min(quote.units, Math.floor(intent.notional / quote.entryPrice / quote.unitStep + 1e-10) * quote.unitStep);
  if (!(units >= quote.unitStep)) throw new RangeError('shared-market-order-below-funded-lot');
  return { ...base, time_in_force: quote.assetClass === 'crypto' ? 'ioc' : 'day',
    qty: (Math.floor(units * 1e9 + 1e-6) / 1e9).toFixed(9), type: 'limit', limit_price: String(quote.entryPrice) };
}
