import assert from 'node:assert/strict';
import test from 'node:test';
import { createAlpacaPrincipalAccountReadService } from '@red-cup-engineering/alpaca-engine/principal-account-read';
import { createBrokerageAuthorityCustody } from '@red-cup-engineering/brokerage-authority-custody-service';
import { formPrincipalOnboardingOffer } from '@red-cup-engineering/financial-brokerage-engine/principal-contract';
import { formPrincipalPaperAccountObservationAuthorization }
  from '@red-cup-engineering/principal-brokerage-interface';

const now = () => '2026-04-01T00:00:00Z';
const principal = 'customer', accountAlias = 'customer-paper', credentialReference = 'custody-reference';
const offer = formPrincipalOnboardingOffer({
  principal, venue: 'alpaca-trading-paper', sponsored: true, scopes: ['account:read', 'positions:read'],
  validUntil: '2026-04-02T00:00:00Z', expectedCapital: { amount: 100, currency: 'USD' },
  riskPolicy: { maximumLossFraction: 0.1, maximumOrderFraction: 0.05, maximumAggregateMultiple: 1, concentrationLimit: 0.25 },
});
const permission = formPrincipalPaperAccountObservationAuthorization({
  now: now(), offer, accountAlias, credentialReference, acceptanceReference: 'consent', validUntil: '2026-04-01T00:10:00Z',
});

async function fixture({ owner = principal, afterRead, positions = [] } = {}) {
  const authorization = structuredClone(permission);
  const paths = [], books = [];
  const resolvePaperObservationAuthorization = () => authorization;
  const authorityCustody = createBrokerageAuthorityCustody({
    resolvePaperObservationAuthorization, clock: now,
    authorityCustody: {
      store() { assert.fail('should not import credentials'); },
      revoke() { assert.fail('should not revoke credentials'); },
      retrieve(reference) {
        assert.equal(reference, credentialReference);
        return { principal: owner, accountReference: accountAlias, environment: 'paper', venue: offer.venue,
          kind: 'alpaca-trading-api-key', credential: { apiKeyId: 'fixture-key', apiSecret: 'fixture-secret' } };
      },
    },
    transport({ method, url }) {
      assert.equal(method, 'GET');
      const { origin, pathname } = new URL(url);
      assert.equal(origin, 'https://paper-api.alpaca.markets');
      paths.push(pathname);
      afterRead?.(authorization, paths.length);
      return { status: 200, body: pathname === '/v2/account' ? { id: 'paper-uuid', cash: '3.00' } : positions };
    },
  });
  const service = createAlpacaPrincipalAccountReadService({
    authorityCustody, resolvePaperObservationAuthorization, clock: now,
    recordObservation(value) { books.push(value); return { id: 'book' }; },
  });
  return { read: () => service({ authorizationReference: permission.id }), paths, books };
}

test('customer paper onboarding observes only through the existing custody reference', async () => {
  const { read, paths, books } = await fixture();
  const result = await read();
  assert.deepEqual(paths, ['/v2/account', '/v2/positions']);
  assert.equal(result.observation.orderEffect, false);
  assert.equal(result.observation.sources.account.reference, result.account.receiptId);
  assert.deepEqual(books[0].value.observation, result.observation);
  assert.doesNotMatch(JSON.stringify([books, result]), /custody-reference|fixture-secret|fixture-key/);
});

test('custody rejects another principal even when the alias matches', async () => {
  const { read, paths, books } = await fixture({ owner: 'someone-else' });
  await assert.rejects(read(), /credential-binding-refused/);
  assert.deepEqual(paths, []);
  assert.deepEqual(books, []);
});

test('revocation before or during the second GET discards the paper reading', async () => {
  for (const stop of [1, 2]) {
    const { read, paths, books } = await fixture({
      afterRead(auth, count) { if (count === stop) auth.revoked = true; },
    });
    await assert.rejects(read(), /authorization-required/);
    assert.equal(paths.length, stop);
    assert.deepEqual(books, []);
  }
});

test('the first reading cannot combine a discovered account with another account’s positions', async () => {
  const { read, books } = await fixture({ positions: [{ account_id: 'different' }] });
  await assert.rejects(read(), /account-mismatch/);
  assert.deepEqual(books, []);
});
