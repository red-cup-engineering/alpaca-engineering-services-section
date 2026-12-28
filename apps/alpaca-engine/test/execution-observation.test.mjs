import assert from 'node:assert/strict';
import test from 'node:test';
import { createAlpacaAdapter } from '../src/venue/adapter.mjs';
import { formPrincipalBrokerageContract, grantBrokerageAuthority }
  from '@red-cup-engineering/financial-brokerage-engine/principal-contract';
import { createAlpacaExecutionProvider } from '../src/venue/execute-intent.mjs';

const clock = () => '2026-04-01T09:00:00Z';
const validUntil = '2026-04-01T10:00:00Z';
const orderId = 'aecc5aad-515b-4565-8989-10352816088b';

function fixture(mode, { existing = false, respond } = {}) {
  const venue = 'alpaca-trading-' + mode;
  const scopes = ['account:read', 'positions:read', 'orders:read', 'activities:read', 'orders:' + mode];
  const contract = formPrincipalBrokerageContract({
    principal: 'customer', venue, accountReference: 'account', scopes, validUntil,
    capital: { amount: 100, currency: 'USD' },
    risk: { maximumLossAmount: 10, maximumOrderNotional: 10, maximumAggregateNotional: 50, concentrationLimit: 0.25 },
  });
  const grant = grantBrokerageAuthority({ contract, adapter: venue, scopes, validUntil, credentialReference: 'fixture' });
  const intent = { id: 'intent', type: 'AggressiveBrokerageOrderIntent', contract: contract.id,
    symbol: 'EXAMPLE', side: 'buy', notional: 5, maximumLoss: 5 };
  const records = structuredClone({ contract, authorityGrant: grant, intent });
  const calls = [];
  let placed = existing;
  const adapter = createAlpacaAdapter({ product: venue, authorityClient: {
    async authorizedRequest({ method, url }) {
      const { pathname, searchParams } = new URL(url);
      calls.push(method + ' ' + pathname);
      const response = respond?.({ records, method, pathname, placed });
      const ok = body => ({ status: 200, body, authorityCustodyReceipt: 'fixture' });
      if (response !== undefined) return ok(response);
      switch (pathname) {
        case '/v2/orders:by_client_order_id':
          return placed ? ok({ id: orderId, client_order_id: searchParams.get('client_order_id'),
            status: 'canceled', filled_qty: '0', side: 'buy', symbol: 'EXAMPLE' })
            : { status: 404, body: {}, authorityCustodyReceipt: 'fixture' };
        case '/v2/account':
          return ok({ id: 'account', equity: '100', buying_power: '100', currency: 'USD', status: 'ACTIVE',
            cash: '100', non_marginable_buying_power: '100', multiplier: '1', shorting_enabled: false });
        case '/v2/positions':
        case '/v2/account/activities':
          return ok([]);
        case '/v2/orders':
          if (method === 'GET') return ok([]);
          placed = true;
          return ok({ id: orderId });
        default: throw new Error('unexpected fixture request');
      }
    },
  } });
  const provider = createAlpacaExecutionProvider({ mode, adapter, clock, resolveExecutionRecords: () => records });
  return { calls, run: () => provider({ contractReference: contract.id, authorityGrantReference: grant.id, intentReference: intent.id }) };
}

for (const mode of ['paper', 'live']) {
  test(mode + ' uses the shared reader before and after a simulated placement', async () => {
    const { calls, run } = fixture(mode);
    const result = await run();
    assert.deepEqual(calls.slice(0, 5), ['GET /v2/orders:by_client_order_id', 'GET /v2/account',
      'GET /v2/positions', 'GET /v2/orders', 'POST /v2/orders']);
    assert.equal(calls.filter(call => call.startsWith('POST')).length, 1);
    assert.ok(result.preTradeAccountReceipt && result.preTradePositionsReceipt && result.preTradeOpenOrdersReceipt);
    assert.ok(result.accountReceipt && result.positionsReceipt);
    assert.equal(result.observationsComplete, true);
    assert.equal(result.accountReconciliationDisposition, 'pending');
  });
}

test('wrong account stops before positions or placement', async () => {
  const { calls, run } = fixture('paper', { respond({ pathname }) {
    if (pathname === '/v2/account') return { id: 'other' };
  } });
  await assert.rejects(run(), /account-mismatch/);
  assert.deepEqual(calls, ['GET /v2/orders:by_client_order_id', 'GET /v2/account']);
});

test('revocation, amended terms and foreign open orders all stop placement', async () => {
  for (const change of [
    ({ records }) => { records.authorityGrant.revoked = true; },
    ({ records }) => { records.intent.notional = 6; },
    () => [{ account_id: 'other', symbol: 'EXAMPLE', side: 'buy', notional: '1' }],
  ]) {
    const { calls, run } = fixture('paper', { respond(input) {
      if (input.pathname === '/v2/orders') return change(input);
    } });
    await assert.rejects(run(), /brokerage-authority|record-changed|account-mismatch/);
    assert.equal(calls.at(-1), 'GET /v2/orders');
  }
});

test('a failed account read after an existing order keeps independent fill evidence', async () => {
  const { calls, run } = fixture('paper', { existing: true, respond({ pathname }) {
    if (pathname === '/v2/positions') return [{ account_id: 'other' }];
  } });
  const result = await run();
  assert.equal(result.idempotent, true);
  assert.equal(result.observationsComplete, false);
  assert.equal(result.pendingReason, 'account-observation-unavailable');
  assert.equal(result.accountReceipt, null);
  assert.equal(result.positionsReceipt, null);
  assert.ok(result.activitiesReceipt);
  assert.ok(calls.every(call => call.startsWith('GET')));
});

test('revocation on the first full fill page prevents a second request', async () => {
  const { calls, run } = fixture('paper', { existing: true, respond({ pathname, records }) {
    if (pathname === '/v2/account/activities') {
      records.authorityGrant.revoked = true;
      return Array.from({ length: 100 }, (_, n) => ({ id: String(n) }));
    }
  } });
  const result = await run();
  assert.equal(result.pendingReason, 'observation-authority-unavailable');
  assert.equal(result.observationsComplete, false);
  assert.equal(result.activitiesReceipt, null);
  assert.equal(calls.filter(call => call === 'GET /v2/account/activities').length, 1);
});
