import { requireBrokerageAccountAuthority } from '@red-cup-engineering/financial-brokerage-engine/account-authority';
import { sha256Hex } from "@red-cup-engineering/semiotic-content-address-system";

export function alpacaAssistBindingReference(subject) {
  if (typeof subject !== 'string' || !subject.trim() || subject.length > 512) throw new TypeError('google-person-subject-required');
  return 'google:' + sha256Hex(subject);
}

export async function resolveAlpacaAssistGrant(reference, resolveBinding, resolveGrant) {
  const record = await resolveBinding(reference);
  if (record?.id !== reference || record.type !== 'AlpacaAssistBinding'
      || record.personIssuer !== 'https://accounts.google.com'
      || alpacaAssistBindingReference(record.personSubject) !== reference
      || ![record.principal, record.contractReference, record.authorityGrantReference]
        .every(value => typeof value === 'string' && value.trim())) {
    throw new TypeError('current-person-alpaca-binding-required');
  }
  const grant = await resolveGrant(record.authorityGrantReference);
  if (grant?.id !== record.authorityGrantReference || grant.principalContract !== record.contractReference
      || grant.principal !== record.principal) throw new TypeError('alpaca-person-authority-mismatch');
  return { record, grant };
}

/** Resolve a host-maintained brokerage binding for the currently verified Person.
 * Login membership never supplies brokerage authority or a caller-selected account. */
export function alpacaAssistAccount({ brokerage, principal }) {
  const identity = principal?.verifiedIdentity;
  if (!principal?.id || identity?.issuer !== 'https://accounts.google.com'
    || identity.subject !== principal.subject || identity.emailVerified !== true) {
    throw new TypeError('verified-alpaca-assist-person-required');
  }
  const reference = alpacaAssistBindingReference(identity.subject);
  const binding = () => resolveAlpacaAssistGrant(reference,
    id => brokerage.readRecord('assist-bindings', id), id => brokerage.readRecord('authority-grants', id));
  const executionReferences = async intentReference => {
    if (typeof intentReference !== 'string' || !intentReference.trim() || intentReference.length > 512) {
      throw new TypeError('recorded-intent-reference-required');
    }
    const { record } = await binding();
    const contract = await brokerage.readRecord('contracts', record.contractReference);
    if (contract.principal !== record.principal) throw new TypeError('alpaca-person-contract-mismatch');
    return { contractReference: record.contractReference, authorityGrantReference: record.authorityGrantReference, intentReference };
  };
  return Object.freeze({
    async connection() {
      try {
        const { record, grant } = await binding();
        const contract = await brokerage.readRecord('contracts', record.contractReference);
        const revoked = grant.revoked !== false || contract.revoked === true;
        if (!revoked) requireBrokerageAccountAuthority(contract, grant);
        const expired = [grant, contract].some(row => !Number.isFinite(Date.parse(row.validUntil)) || Date.parse(row.validUntil) <= Date.now());
        return { configured: true, venue: grant.venue, revoked, expired };
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return { configured: false, reason: 'No brokerage authority is bound to this signed-in person.' };
      }
    },
    observe() {
      return brokerage.observe({ bindingReference: reference });
    },
    async readiness({ intentReference }) {
      return brokerage.preflight(await executionReferences(intentReference));
    },
    async execute({ intentReference }) {
      return brokerage.execute(await executionReferences(intentReference));
    },
  });
}
