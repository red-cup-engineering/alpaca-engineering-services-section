import { isDeepStrictEqual } from 'node:util';
import { observeBrokerageAccount, requireBrokerageReadAccess } from '@red-cup-engineering/financial-brokerage-engine/account-observation';
import { requirePaperObservationAuthorization } from '@red-cup-engineering/brokerage-authority-custody-service';
import { createAlpacaAdapter } from '@red-cup-engineering/pluggable-venue-adapter-service/alpaca';
import { clean } from '@red-cup-engineering/pluggable-venue-adapter-service/venue-record';
import { semanticIdOf } from '@red-cup-engineering/computer-code-engine/semiotic-expression-notation/semantic-content-identity';
import { resolveAlpacaAssistGrant } from './assist-account.mjs';

const identify = semanticIdOf('brokerage.alpaca-principal-account-read.record');
const resources = ['account', 'positions'];

// Keep the independently recorded receipt intact through portfolio planning.
// A paper discovery receipt has no grant and cannot satisfy a mandate.
export function requireAlpacaAccountObservation(receipt, { contract, authorityGrant, now }) {
  const binding = requireBrokerageReadAccess({ contract, grant: authorityGrant }, resources, Date.parse(now));
  if (receipt?.type !== 'PrincipalAlpacaAccountObservationReceipt' || receipt.version !== 1
      || receipt.authorityGrant !== binding.grant || receipt.principal !== binding.principal
      || receipt.venue !== binding.venue || receipt.accountReference !== binding.accountReference
      || receipt.account?.payload?.id !== binding.accountReference || !Array.isArray(receipt.positions?.payload)
      || !Number.isFinite(Date.parse(receipt.observedAt)) || Date.parse(receipt.observedAt) > Date.parse(now)) {
    throw new TypeError('current-contract-bound-broker-observation-required');
  }
  const { id, independentBooksReceipt: book, ...body } = receipt;
  if ((!book?.id && !book?.graph && !book?.recordReceipt) || id !== identify(body)) {
    throw new TypeError('independently-recorded-principal-alpaca-observation-required');
  }
  return receipt;
}

// Resolvers are host-owned and scoped to the customer. A paper permission
// precedes account discovery. A grant always requires its actual contract.
export function createAlpacaPrincipalAccountReadService({
  resolveAuthorityGrant, resolveContract, resolveAssistBinding, resolvePaperObservationAuthorization,
  authorityCustody, recordObservation, clock = () => new Date().toISOString(),
} = {}) {
  const contracted = typeof resolveAuthorityGrant === 'function' && typeof resolveContract === 'function';
  const onboarding = typeof resolvePaperObservationAuthorization === 'function';
  if ((!contracted && !onboarding) || typeof authorityCustody?.authorizedRequest !== 'function'
      || typeof recordObservation !== 'function') throw new TypeError('principal-read-resolver-custody-and-recorder-required');

  async function resolve({ bindingReference, authorityGrantReference, authorizationReference }) {
    const selectors = [bindingReference, authorityGrantReference, authorizationReference].filter(v => v !== undefined);
    if (selectors.length !== 1 || typeof selectors[0] !== 'string' || !selectors[0].trim()) {
      throw new TypeError('one-account-authority-reference-required');
    }
    if (authorizationReference !== undefined) {
      if (!onboarding) throw new TypeError('paper-observation-unavailable');
      const permission = requirePaperObservationAuthorization(
        await resolvePaperObservationAuthorization(authorizationReference), authorizationReference, Date.parse(clock()));
      return { connection: { type: 'AccountReadConnection', principal: permission.principal,
        venue: permission.venue, reference: permission.id, expiresAt: permission.validUntil,
        scopes: permission.scopes, revoked: permission.revoked,
        accountAlias: permission.accountAlias, credentialReference: permission.credentialReference } };
    }
    if (!contracted) throw new TypeError('contract-and-grant-resolvers-required');
    let grant;
    if (bindingReference !== undefined) {
      if (typeof resolveAssistBinding !== 'function') throw new TypeError('alpaca-assist-binding-resolver-required');
      ({ grant } = await resolveAlpacaAssistGrant(bindingReference, resolveAssistBinding, resolveAuthorityGrant));
    } else {
      grant = await resolveAuthorityGrant(authorityGrantReference);
      if (grant?.id !== authorityGrantReference) throw new TypeError('alpaca-authority-reference-mismatch');
    }
    if (!['alpaca-trading-paper', 'alpaca-trading-live'].includes(grant.venue)) throw new TypeError('alpaca-venue-required');
    return { grant, contract: await resolveContract(grant.principalContract) };
  }

  const preflight = async request => {
    const access = await resolve(request);
    requireBrokerageReadAccess(access, resources, Date.parse(clock()));
    return { venue: (access.grant ?? access.connection).venue };
  };

  const read = async request => {
    const selection = structuredClone(request);
    const initial = structuredClone(await resolve(selection));
    const { grant, connection } = initial;
    const { venue, principal } = grant ?? connection;
    let first = true;
    const resolveAccess = async () => {
      if (first) { first = false; return initial; }
      const current = await resolve(selection);
      if (!isDeepStrictEqual(initial, current)) throw new TypeError('alpaca-account-binding-changed');
      return current;
    };
    const { observation, receipts } = await observeBrokerageAccount({
      resolveAccess, resources, clock, adapter: createAlpacaAdapter({ product: venue, authorityClient: authorityCustody }),
    });
    const evidence = row => ({ receiptId: row.id, venueRequestId: row.venueRequestId, payload: row.payload });
    const body = {
      type: 'PrincipalAlpacaAccountObservationReceipt', version: 1, principal, venue,
      accountReference: receipts.account.accountReference, observedAt: observation.observedAt,
      ...(grant ? { authorityGrant: grant.id } : { observationAuthorization: connection.reference }),
      account: evidence(receipts.account), positions: evidence(receipts.positions),
      observation, scopesUsed: observation.scopesUsed, orderEffect: false, secretBytesReturned: false,
    };
    const receipt = Object.freeze({ id: identify(body), ...body });
    const book = await recordObservation({ type: 'principal-alpaca-account-observed', value: receipt, recordedAt: body.observedAt });
    if (!book?.id && !book?.graph && !book?.recordReceipt) throw new TypeError('principal-read-independent-book-receipt-required');
    requireBrokerageReadAccess(await resolveAccess(), resources, Date.parse(clock()));
    return Object.freeze({ ...receipt, independentBooksReceipt: clean(book) });
  };
  return Object.freeze(Object.assign(read, {
    preflight, contracted, onboarding, originatingActor: 'urn:ame:alpaca-principal-account-read-service',
    externalEvidence: (_request, output) => [{ uri: 'urn:brokerage:alpaca-account:' + encodeURIComponent(output.accountReference), digest: output.id }],
  }));
}
