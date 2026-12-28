import assert from 'node:assert/strict';
import test from 'node:test';
import { alpacaAssistAccount, alpacaAssistBindingReference } from '../src/assist-account.mjs';
import { createAlpacaPrincipalAccountReadService, requireAlpacaAccountObservation } from '../src/principal-account-read.mjs';

const subject = 'verified-user';
const principal = { id: 1, subject, verifiedIdentity: { subject, emailVerified: true, issuer: 'https://accounts.google.com' } };
function fixture(mode, onRead) {
  const venue = 'alpaca-trading-' + mode;
  const binding = { id: alpacaAssistBindingReference(subject), type: 'AlpacaAssistBinding',
    personSubject: subject, personIssuer: principal.verifiedIdentity.issuer, principal: 'person',
    contractReference: 'contract', authorityGrantReference: 'grant' };
  const contract = { id: 'contract', type: 'PrincipalBrokerageServiceContract', principal: 'person',
    venue, accountReference: 'uuid', scopes: ['account:read', 'positions:read'], validUntil: '2027-01-01T00:00:00Z' };
  const grant = { ...contract, id: 'grant', principalContract: contract.id, adapter: venue,
    type: 'RevocableBrokerageAuthorityGrant', revoked: false, credentialReference: 'key-reference' };
  const calls = [], books = [];
  const observe = createAlpacaPrincipalAccountReadService({
    resolveAuthorityGrant: () => grant, resolveContract: () => contract, resolveAssistBinding: () => binding,
    clock: () => '2026-04-01T00:00:00Z',
    recordObservation: value => { books.push(value); return { id: 'book' }; },
    authorityCustody: { authorizedRequest({ method, url, product }) {
      assert.equal(method, 'GET');
      assert.equal(product, venue);
      assert.equal(new URL(url).hostname, mode === 'paper' ? 'paper-api.alpaca.markets' : 'api.alpaca.markets');
      calls.push(new URL(url).pathname);
      const body = onRead?.({ grant, binding, contract });
      return { status: 200, headers: { 'x-request-id': 'request' }, authorityCustodyReceipt: 'receipt',
        body: body ?? (url.endsWith('/account') ? { id: 'uuid', cash: '1.23', privateKeyPem: 'must-not-escape' } : []) };
    } },
  });
  const brokerage = { observe, readRecord: kind => ({
    'assist-bindings': binding, 'authority-grants': grant, contracts: contract,
  })[kind] };
  return { account: alpacaAssistAccount({ principal, brokerage }), binding, contract, grant, calls, books };
}

for (const mode of ['paper', 'live']) test('authenticated ' + mode + ' observation uses only the bound venue', async () => {
  const { account, calls, books } = fixture(mode);
  const receipt = await account.observe();
  assert.deepEqual(calls, ['/v2/account', '/v2/positions']);
  assert.equal(receipt.observation.sources.positions.count, 0);
  assert.equal(receipt.account.payload.cash, '1.23');
  assert.equal(books.length, 1);
  assert.deepEqual(books[0].value.observation, receipt.observation);
  assert.deepEqual(receipt.scopesUsed, receipt.observation.scopesUsed);
  assert.doesNotMatch(JSON.stringify([receipt, books]), /must-not-escape|key-reference/);
});

test('a replaced binding or revoked grant prevents recording and the next request', async () => {
  for (const change of [
    ({ binding }) => { binding.contractReference = 'other'; },
    ({ grant }) => { grant.revoked = true; },
    ({ contract }) => { contract.accountReference = 'other'; },
  ]) {
    const { account, calls, books } = fixture('paper', change);
    await assert.rejects(account.observe());
    assert.deepEqual(calls, ['/v2/account']);
    assert.equal(books.length, 0);
  }
});

test('wrong venue account stops before any positions request', async () => {
  const { account, calls, books } = fixture('paper', () => ({ id: 'different' }));
  await assert.rejects(account.observe(), /account-mismatch/);
  assert.deepEqual(calls, ['/v2/account']);
  assert.deepEqual(books, []);
});

test('portfolio planning needs the original receipt and the same current mandate', async () => {
  const { account, contract, grant } = fixture('paper');
  const result = await account.observe();
  const mandate = { contract, authorityGrant: grant, now: '2026-04-01T00:01:00Z' };
  assert.equal(requireAlpacaAccountObservation(result, mandate), result);
  for (const change of [
    { principal: 'another' }, { accountReference: 'another' }, { authorityGrant: 'another' },
    { independentBooksReceipt: null }, { positions: { ...result.positions, payload: [{ symbol: 'EXAMPLE' }] } },
  ]) {
    assert.throws(() => requireAlpacaAccountObservation({ ...result, ...change }, mandate));
  }
  grant.revoked = true;
  assert.throws(() => requireAlpacaAccountObservation(result, mandate));
});
