import test from 'node:test';
import assert from 'node:assert/strict';
import { alpaca } from '../../src/assist/configuration.mjs';

for (const environment of ['paper', 'live']) test(environment + ' verifies all read endpoints without a grant or order route', async () => {
  const secret = alpaca.parse({ environment, apiKeyId: 'example-id', apiSecret: 'example-secret' });
  const calls = [];
  const result = await alpaca.read({ principalId: 1, secret, now: Date.now,
    current: async () => ({ scopes: alpaca.scopes, expiresAt: null }),
    fetchImpl: async (url, options) => {
      assert.equal(new URL(url).host, environment === 'paper' ? 'paper-api.alpaca.markets' : 'api.alpaca.markets');
      assert.equal(options.method, 'GET');
      assert.equal(options.headers['APCA-API-KEY-ID'], secret.apiKeyId);
      assert.equal(options.headers['APCA-API-SECRET-KEY'], secret.apiSecret);
      calls.push(new URL(url).pathname);
      return Response.json(calls.length === 1 ? { id: 'abc', status: 'ACTIVE', currency: 'USD', cash: '1.00', equity: '2.00' } : []);
    } });
  assert.deepEqual(calls, ['/v2/account', '/v2/positions', '/v2/orders', '/v2/account/activities']);
  assert.equal(result.cash, '1.00');
  assert.doesNotMatch(JSON.stringify(result), /example-secret|example-id/);
});

test('disconnected account data cannot be spliced into the next customer’s reading', async () => {
  let count = 0;
  await assert.rejects(alpaca.read({ principalId: 1, secret: { environment: 'live' }, now: Date.now,
    current: async () => ({ scopes: alpaca.scopes, expiresAt: null }),
    fetchImpl: async () => Response.json(++count === 1 ? { id: 'one' } : [{ account_id: 'two' }]),
  }), /account-mismatch/);
  assert.equal(count, 2);
});
