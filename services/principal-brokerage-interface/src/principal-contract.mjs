import { semanticIdOf } from "@red-cup-engineering/computer-code-engine/semiotic-expression-notation/semantic-content-identity";
import { refuseCredentials } from "@red-cup-engineering/financial-brokerage-engine/principal-contract";
const semanticId = semanticIdOf("brokerage.principal-brokerage-interface.record");
const identify = body => ({ id: semanticId(body), ...body });
const text = (value, label) => {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(label + "-required");
  return value;
};

// This deliberately precedes a service contract: it can establish only the
// readonly facts needed to price a later mandate, never capital or order power.
export function formPrincipalPaperAccountObservationAuthorization({ offer, acceptanceReference, accountAlias, credentialReference, validUntil, now = new Date().toISOString() }) {
  refuseCredentials({ offer, acceptanceReference, accountAlias, credentialReference, validUntil, now });
  if (offer?.type !== "PrincipalBrokerageOnboardingOffer" || offer.venue !== "alpaca-trading-paper" || offer.sponsored !== true) throw new TypeError("sponsored-paper-onboarding-offer-required");
  if (!offer.scopes?.includes("account:read") || !offer.scopes?.includes("positions:read")) throw new TypeError("paper-observation-scopes-unavailable");
  const issued = Date.parse(now), expiry = Date.parse(validUntil), offerExpiry = Date.parse(offer.validUntil);
  if (!Number.isFinite(issued) || !Number.isFinite(expiry) || expiry <= issued || expiry - issued > 15 * 60 * 1000 || expiry > offerExpiry) throw new TypeError("paper-observation-lifetime-refused");
  return Object.freeze(identify({ type: "PrincipalPaperAccountObservationAuthorization", version: 1,
    onboardingOffer: offer.id, principal: offer.principal, venue: "alpaca-trading-paper", acceptanceReference: text(acceptanceReference, "acceptance-reference"),
    accountAlias: text(accountAlias, "account-alias"), credentialReference: text(credentialReference, "credential-reference"),
    scopes: ["account:read", "positions:read"], issuedAt: now, validUntil, revoked: false,
    effect: "readonly-paper-account-and-positions-observation-no-capital-claim-no-order-authority" }));
}

export function revokePrincipalPaperAccountObservationAuthorization(authorization, revokedAt, reason) {
  if (authorization?.type !== "PrincipalPaperAccountObservationAuthorization") throw new TypeError("paper-observation-authorization-required");
  return Object.freeze(identify({ type: "PrincipalPaperAccountObservationAuthorizationRevocation", version: 1, authorization: authorization.id,
    revokedAt: text(revokedAt, "revoked-at"), reason: text(reason, "reason"), effective: true }));
}
