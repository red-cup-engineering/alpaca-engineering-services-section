import { isDeepStrictEqual } from 'node:util';
import { observeBrokerageAccount, requireBrokerageReadAccess } from '@red-cup-engineering/financial-brokerage-engine/account-observation';
import { correlateOrderFills, readOrderFills } from "./fills.mjs";
import { alpacaClientOrderId, alpacaOrderForIntent } from './order.mjs';
import { verifySignedRecord } from "@red-cup-engineering/strategy-evaluation-service";
import { EMPTY_WITNESS_ROOT, identifyJsonSemanticContent } from "@red-cup-engineering/computer-code-engine/semiotic-expression-notation/semantic-content-identity";

const identify = (body) => ({ id: identifyJsonSemanticContent({
  objectKind: "brokerage.execution-transport.record",
  value: body,
  witnessRoot: EMPTY_WITNESS_ROOT,
}).id, ...body });
const reference = (value, label) => { if (typeof value !== "string" || value.trim() === "") throw new TypeError(`${label}-required`); return value; };

const successfulReceipt = (receipt) => Number.isInteger(receipt?.status) && receipt.status >= 200 && receipt.status < 300;
const decimal = (value, label) => {
  if (!(typeof value === 'number' || (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/u.test(value)))
      || !Number.isFinite(Number(value))) throw new TypeError(label + '-invalid');
  return Number(value);
};
const money = (value, label) => {
  const amount = decimal(value, label);
  if (!Number.isFinite(amount) || amount < 0) throw new TypeError(`${label}-invalid`);
  return amount;
};
const marketValue = (position) => {
  const amount = decimal(position?.market_value ?? position?.marketValue, 'position-market-value');
  if (!Number.isFinite(amount)) throw new TypeError("position-market-value-invalid");
  return amount;
};

/**
 * Admit one new venue effect from observations made immediately before it.
 *
 * This deliberately does not compare equity with a persisted high-water mark:
 * a transfer, account reset, or broker correction is not evidence of a loss.
 * The enforceable facts are the broker's current equity, buying power, and
 * already-open exposure against the contract the principal actually granted.
 */
export function assessCurrentExecutionCapacity({ contract, intent, accountReceipt, positionsReceipt, openOrdersReceipt }) {
  if (!successfulReceipt(accountReceipt) || !successfulReceipt(positionsReceipt) || !successfulReceipt(openOrdersReceipt)) throw new TypeError("pretrade-broker-observation-refused");
  const account = accountReceipt.payload;
  const positions = positionsReceipt.payload;
  const openOrders = openOrdersReceipt.payload;
  if (!Array.isArray(openOrders) || openOrders.length >= 500) throw new TypeError("complete-bounded-open-orders-required");
  if (!account || typeof account !== "object" || !Array.isArray(positions)) throw new TypeError("pretrade-broker-payload-invalid");
  if (String(account.status ?? "").toUpperCase() !== "ACTIVE" || account.trading_blocked === true || account.account_blocked === true) throw new TypeError("brokerage-account-not-tradable");
  if (String(account.currency ?? "").toUpperCase() !== String(contract?.capital?.currency ?? "").toUpperCase()) throw new TypeError("account-and-contract-currency-mismatch");
  const equity = money(account.equity, "account-equity");
  const buyingPower = money(account.buying_power ?? account.buyingPower ?? account.cash, "account-buying-power");
  if (equity === 0) throw new RangeError("account-equity-empty");
  const notional = money(intent?.notional, "intent-notional");
  if (notional === 0) throw new RangeError("intent-notional-empty");
  const maximumAggregateNotional = money(contract?.risk?.maximumAggregateNotional, "contract-maximum-aggregate-notional");
  const concentrationLimit = Number(contract?.risk?.concentrationLimit);
  if (!Number.isFinite(concentrationLimit) || concentrationLimit <= 0 || concentrationLimit > 1) throw new TypeError("contract-concentration-limit-invalid");
  if (!['buy', 'sell'].includes(intent?.side)) throw new TypeError("intent-side-invalid");
  const normalizedSymbol = String(intent.symbol ?? "").toUpperCase();
  if (!normalizedSymbol) throw new TypeError("intent-symbol-required");
  const positionValues = positions.map((position) => ({ symbol: String(position?.symbol ?? "").toUpperCase(), value: marketValue(position) }));
  if (positionValues.some(({ symbol }) => !symbol)) throw new TypeError("position-symbol-invalid");
  const currentSymbolValue = positionValues.filter(({ symbol }) => symbol === normalizedSymbol).reduce((sum, position) => sum + position.value, 0);
  const exposure = new Map();
  for (const p of positionValues) {
    const range = exposure.get(p.symbol) ?? { held: 0, buys: 0, sells: 0 };
    range.held += p.value; exposure.set(p.symbol, range);
  }
  for (const order of openOrders) {
    const symbol = String(order.symbol ?? '').toUpperCase();
    if (!symbol || !['buy', 'sell'].includes(order.side)) throw new TypeError('open-order-symbol-and-side-required');
    let reserved;
    if (order.notional != null) reserved = money(order.notional, 'open-order-notional');
    else {
      const quantity = money(order.qty, 'open-order-quantity');
      const filled = money(order.filled_qty ?? 0, 'open-order-filled-quantity');
      if (filled > quantity || order.type !== 'limit' || order.limit_price == null) throw new TypeError('bounded-open-order-price-required');
      reserved = (quantity - filled) * money(order.limit_price, 'open-order-limit-price');
    }
    const range = exposure.get(symbol) ?? { held: 0, buys: 0, sells: 0 };
    range[order.side === 'buy' ? 'buys' : 'sells'] += reserved; exposure.set(symbol, range);
  }
  const range = exposure.get(normalizedSymbol) ?? { held: 0, buys: 0, sells: 0 };
  if (intent.side === 'buy' && notional > buyingPower) throw new RangeError('insufficient-current-buying-power');
  // Buying power can contain margin capacity. In a live contract, the default
  // mandate is cash-funded; borrowed buying power requires an explicit grant
  // in the principal's recorded risk policy, not merely permissive broker settings.
  const cashOnly = contract.venue === 'alpaca-trading-live' && contract.risk.allowBorrowedFunds !== true;
  let unborrowedBuyingPower = null;
  if (cashOnly && intent.side === 'buy') {
    // Incomplete broker observations must not silently mean that leverage is
    // absent or that cash equals buying power.
    if (String(account.multiplier) !== '1' || account.shorting_enabled !== false)
      throw new TypeError('unleveraged-live-account-required');
    const cash = account.cash, nonMarginable = account.non_marginable_buying_power ?? account.nonMarginableBuyingPower;
    if (!['string', 'number'].includes(typeof cash) || !['string', 'number'].includes(typeof nonMarginable)
        || (typeof cash === 'string' && !cash.trim()) || (typeof nonMarginable === 'string' && !nonMarginable.trim()))
      throw new TypeError('complete-unborrowed-cash-observation-required');
    unborrowedBuyingPower = Math.min(money(cash, 'account-cash'), money(nonMarginable, 'account-non-marginable-buying-power'));
    if (notional > unborrowedBuyingPower) throw new RangeError('insufficient-unborrowed-cash');
  }
  if (intent.side === 'sell' && (contract.risk.shorting !== true || cashOnly) && range.held < range.sells + notional)
    throw new RangeError('sell-would-create-unapproved-short-position');
  const worstExposure = r => Math.max(Math.abs(r.held - r.sells), Math.abs(r.held + r.buys));
  const currentAggregateNotional = [...exposure.values()].reduce((sum, r) => sum + worstExposure(r), 0);
  range[intent.side === 'buy' ? 'buys' : 'sells'] += notional; exposure.set(normalizedSymbol, range);
  const aggregateNotional = [...exposure.values()].reduce((sum, r) => sum + worstExposure(r), 0);
  const postTradeSymbolValue = worstExposure(range);
  if (aggregateNotional > maximumAggregateNotional) throw new RangeError("current-aggregate-exposure-limit-exceeded");
  const concentration = Math.abs(postTradeSymbolValue) / equity;
  if (concentration > concentrationLimit) throw new RangeError("current-concentration-limit-exceeded");
  return Object.freeze({ openOrdersReceipt: openOrdersReceipt.id, equity, buyingPower, unborrowedBuyingPower, cashOnly, currentAggregateNotional, aggregateNotional, postTradeSymbolNotional: Math.abs(postTradeSymbolValue), concentration, maximumAggregateNotional, concentrationLimit });
}

const capacityResources = Object.freeze(["account", "positions", "orders"]);

function validateExecution(mode, { contract, authorityGrant, intent, revocation, now, trustedPromotionActorKeys }) {
  requireBrokerageReadAccess({ contract, grant: authorityGrant }, capacityResources, Date.parse(now));
  if (intent?.type !== "AggressiveBrokerageOrderIntent" || intent.contract !== contract.id) throw new TypeError(`contract-bound-${mode}-intent-required`);
  if (contract.venue !== `alpaca-trading-${mode}` || revocation?.effective === true) throw new TypeError(`${mode}-order-authority-refused`);
  for (const scope of [`orders:${mode}`, "activities:read"]) {
    if (!contract.scopes.includes(scope) || !authorityGrant.scopes.includes(scope)) throw new TypeError(`${mode}-order-scope-refused`);
  }
  if (intent.notional > contract.risk.maximumOrderNotional || intent.maximumLoss > contract.risk.maximumLossAmount) throw new RangeError(`${mode}-execution-limit-exceeded`);
  // The obsmetrologia paper-promotion certificate names a paper-only scope; gating on mode
  // keeps a live contract that (erroneously) carried this scope from being evaluated against it,
  // matching the historical behavior where live execution never referenced promotion certificates.
  if (mode === "paper" && contract.scopes.includes("strategy:obsmetrologia-paper-promotion")) {
    const certificate = verifySignedRecord(intent.promotionCertificate, "ObsmetrologiaPaperPromotionCertificate", "promotionActor", trustedPromotionActorKeys, "obsmetrologia-promotion");
    if (certificate.id !== intent.promotionCertificate.id || certificate.candidate !== intent.strategyCandidate || certificate.paperPromotionEstablished !== true || certificate.liveReadinessEstablished !== false) throw new TypeError("obsmetrologia-paper-promotion-invalid");
  }
}
const TERMINAL_ORDER_STATUSES = new Set(["filled", "canceled", "expired", "rejected"]);
function correlatedOrder(receipt, clientOrderId, phase) {
  if (receipt?.status === 404) return null;
  if (!Number.isInteger(receipt?.status) || receipt.status < 200 || receipt.status >= 300) throw new TypeError(`${phase}-order-lookup-refused`);
  if (receipt.payload?.client_order_id !== clientOrderId) throw new TypeError(`${phase}-order-client-id-mismatch`);
  return receipt;
}
export function createAlpacaExecutionProvider({ mode, resolveExecutionRecords, adapter, trustedPromotionActorKeys = {}, clock = () => new Date().toISOString() }) {
  if (mode !== "paper" && mode !== "live") throw new TypeError("alpaca-execution-mode-required");
  if (typeof resolveExecutionRecords !== "function" || !["readAccount", "listPositions", "listOpenOrders", "getOrderByClientOrderId", "placeOrder", "listActivities"].every((method) => typeof adapter?.[method] === "function")) throw new TypeError(`${mode}-execution-resolver-and-adapter-required`);
  const locks = new Map();
  const resolve = async (request) => {
    const references = Object.freeze({ contractReference: reference(request?.contractReference, "contract-reference"), authorityGrantReference: reference(request?.authorityGrantReference, "authority-grant-reference"), intentReference: reference(request?.intentReference, "intent-reference") });
    const records = structuredClone(await resolveExecutionRecords(references));
    if (records?.contract?.id !== references.contractReference || records?.authorityGrant?.id !== references.authorityGrantReference || records?.intent?.id !== references.intentReference) throw new TypeError(`${mode}-execution-resolved-record-reference-mismatch`);
    const now = clock(); validateExecution(mode, { ...records, now, trustedPromotionActorKeys }); return { references, records, now };
  };
  const receiptType = `Alpaca${mode[0].toUpperCase()}${mode.slice(1)}ExecutionAndReconciliationReceipt`;
  const liveVenueEffect = mode === "live";
  const pending = ({ records, now, clientOrderId, placement, reason, order = null, idempotent = false, preTradeAccountReceipt = null, preTradePositionsReceipt = null, capacity = null }) => Object.freeze(identify({ type: receiptType, version: 1, contract: records.contract.id, authorityGrant: records.authorityGrant.id, intent: records.intent.id, clientOrderId, idempotent, placementReceipt: placement?.id ?? null, placementStatus: placement?.status ?? null, orderReceipt: order?.id ?? null, orderVenueStatus: order?.payload?.status ?? null, preTradeAccountReceipt, preTradePositionsReceipt, executionCapacity: capacity, accountReceipt: null, positionsReceipt: null, activitiesReceipt: null, observationsComplete: false, activityCorrelationClaimed: false, orderObservationDisposition: "pending", accountReconciliationDisposition: "pending", pendingReason: reason, observedAt: now, strategySelectedByTransport: false, credentialsExported: false, liveVenueEffect }));
  const executeLocked = async (initial) => {
    // Keep the same account, mandate and intent from lock selection through
    // the last read. Reusing a reference for different terms is a refusal.
    const current = async () => {
      const next = await resolve(initial.references);
      for (const key of ["contract", "authorityGrant", "intent"]) {
        if (!isDeepStrictEqual(next.records[key], initial.records[key])) {
          throw new TypeError("execution-record-changed");
        }
      }
      return next;
    };
    const observe = resources => observeBrokerageAccount({
      createAdapter: () => adapter, resources, clock,
      resolveAccess: async () => {
        const { records } = await current();
        return { contract: records.contract, grant: records.authorityGrant };
      },
    });
    const first = await current(), clientOrderId = alpacaClientOrderId(mode, first.records.contract.id, first.records.intent.id);
    const initialReceipt = await adapter.getOrderByClientOrderId({ grant: first.records.authorityGrant, clientOrderId, now: first.now });
    let order = correlatedOrder(initialReceipt, clientOrderId, "initial"), placement = null, idempotent = Boolean(order);
    let preTradeAccount = null, preTradePositions = null, preTradeOpenOrders = null, capacity = null;
    if (!order) {
      const { receipts } = await observe(capacityResources);
      ({ account: preTradeAccount, positions: preTradePositions, orders: preTradeOpenOrders } = receipts);
      const second = await current();
      if (preTradeAccount.payload.id !== second.records.authorityGrant.accountReference) throw new TypeError("pretrade-account-authority-binding-mismatch");
      capacity = assessCurrentExecutionCapacity({ contract: second.records.contract, intent: second.records.intent, accountReceipt: preTradeAccount, positionsReceipt: preTradePositions, openOrdersReceipt: preTradeOpenOrders });
      const venueOrder = alpacaOrderForIntent({ mode, contract: second.records.contract, intent: second.records.intent, now: second.now });
      try { placement = await adapter.placeOrder({ grant: second.records.authorityGrant, order: venueOrder, operationAuthorizationReference: second.records.intent.id, now: second.now }); }
      catch { placement = null; }
      let post;
      try { post = await current(); }
      catch { return pending({ records: second.records, now: second.now, clientOrderId, placement, reason: "post-effect-authority-unavailable", preTradeAccountReceipt: preTradeAccount.id, preTradePositionsReceipt: preTradePositions.id, capacity }); }
      let postReceipt;
      try { postReceipt = await adapter.getOrderByClientOrderId({ grant: post.records.authorityGrant, clientOrderId, now: post.now }); }
      catch { return pending({ records: post.records, now: post.now, clientOrderId, placement, reason: "post-order-lookup-unavailable", preTradeAccountReceipt: preTradeAccount.id, preTradePositionsReceipt: preTradePositions.id, capacity }); }
      if (postReceipt.status !== 404 && (!Number.isInteger(postReceipt.status) || postReceipt.status < 200 || postReceipt.status >= 300)) return pending({ records: post.records, now: post.now, clientOrderId, placement, reason: "post-order-lookup-refused", preTradeAccountReceipt: preTradeAccount.id, preTradePositionsReceipt: preTradePositions.id, capacity });
      order = correlatedOrder(postReceipt, clientOrderId, "post-effect");
      if (!order) return pending({ records: post.records, now: post.now, clientOrderId, placement, reason: "post-order-not-yet-observed", preTradeAccountReceipt: preTradeAccount.id, preTradePositionsReceipt: preTradePositions.id, capacity });
      first.records = post.records; first.now = post.now;
    }
    // The order may already exist. Keep independent fill evidence if an
    // account read fails, but discard both if the authority changed.
    const [accountRead, fillRead] = await Promise.allSettled([
      observe(["account", "positions"]),
      readOrderFills(adapter, { orderId: order.payload.id, current }),
    ]);
    let observed;
    try { observed = await current(); }
    catch {
      return pending({ records: first.records, now: first.now, clientOrderId, placement, order, idempotent,
        reason: "observation-authority-unavailable", preTradeAccountReceipt: preTradeAccount?.id ?? null,
        preTradePositionsReceipt: preTradePositions?.id ?? null, capacity });
    }
    const receipts = accountRead.status === "fulfilled" ? accountRead.value.receipts : null;
    const fills = fillRead.status === "fulfilled" ? fillRead.value : null;
    const terminal = TERMINAL_ORDER_STATUSES.has(String(order.payload?.status ?? "").toLowerCase());
    let fillReconciliation = null;
    if (fills) {
      try { fillReconciliation = correlateOrderFills(order.payload, fills.payload, { complete: fills.complete }); }
      catch (error) { fillReconciliation = { disposition: "pending", reason: error.message, realizedPnlUsd: null }; }
    }
    return Object.freeze(identify({
      type: receiptType, version: 1, contract: observed.records.contract.id,
      authorityGrant: observed.records.authorityGrant.id, intent: observed.records.intent.id,
      clientOrderId, idempotent, placementReceipt: placement?.id ?? null, placementStatus: placement?.status ?? null,
      orderReceipt: order.id, orderVenueStatus: order.payload.status,
      preTradeAccountReceipt: preTradeAccount?.id ?? null, preTradePositionsReceipt: preTradePositions?.id ?? null,
      preTradeOpenOrdersReceipt: preTradeOpenOrders?.id ?? null, executionCapacity: capacity,
      accountReceipt: receipts?.account.id ?? null, positionsReceipt: receipts?.positions.id ?? null,
      activitiesReceipt: fills?.id ?? null, observationsComplete: Boolean(receipts && fills?.complete),
      fillReconciliation, activityPageReceipts: fills?.pageReceipts ?? [],
      activityCorrelationClaimed: fillReconciliation?.disposition === "order-fills-correlated",
      orderObservationDisposition: terminal ? "terminal-order-observed" : "pending",
      accountReconciliationDisposition: "pending",
      pendingReason: !receipts ? "account-observation-unavailable" : !fills?.complete ? "fill-observation-incomplete"
        : terminal ? "account-content-not-correlated" : "order-nonterminal",
      observedAt: observed.now, strategySelectedByTransport: false, credentialsExported: false, liveVenueEffect,
    }));
  };
  const provider = async (request) => {
    const current = await resolve(request);
    const accountKey = `${mode}:${reference(current.records.authorityGrant.accountReference, "account-reference")}`;
    const prior = locks.get(accountKey) ?? Promise.resolve();
    let release; const held = new Promise((resolveHeld) => { release = resolveHeld; }); const chain = prior.then(() => held); locks.set(accountKey, chain);
    await prior;
    try { return await executeLocked(current); }
    finally { release(); if (locks.get(accountKey) === chain) locks.delete(accountKey); }
  };
  Object.defineProperties(provider, { originatingActor: { value: "urn:ame:brokerage-execution-transport-service", enumerable: true }, preflight: { value: async (request) => { await resolve(request); }, enumerable: true }, externalEvidence: { value: (_request, output) => [{ uri: `urn:brokerage:${mode}-execution:${encodeURIComponent(output.clientOrderId)}`, digest: output.id }], enumerable: true } });
  return Object.freeze(provider);
}
