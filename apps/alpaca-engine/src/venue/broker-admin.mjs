import { clean, rejectCredentials, identifyVenueRecord as identify, captureVenueOperations } from '@red-cup-engineering/venue-algebra/record';
import { requireVenueGrant } from '@red-cup-engineering/venue-algebra/authority';

export function createAlpacaBrokerAdministrator({ baseUrl = "https://broker-api.alpaca.markets", authorityClient }) {
  if (typeof authorityClient?.authorizedRequest !== "function") throw new TypeError("authority-custody-client-required");
  const targetBaseUrl = new URL(baseUrl).href;
  const call = async ({ grant, scope, method, path, body, now = new Date().toISOString() }) => {
    requireVenueGrant(grant, 'alpaca-broker', [scope], Date.parse(now));
    rejectCredentials(body);
    const response = await authorityClient.authorizedRequest({ credentialReference: grant.credentialReference, product: "alpaca-broker", scope, method, url: new URL(path, targetBaseUrl).toString(), body });
    const record = { type: "AlpacaBrokerAdministrationReceipt", version: 1, grant: grant.id, scope, method, path,
      status: response.status, venueRequestId: response.headers?.["x-request-id"] ?? null, payload: clean(response.body),
      authorityCustodyReceipt: response.authorityCustodyReceipt, observedAt: now, strategyAuthority: false, customerAssetOwnership: false, credentialsExported: false };
    return Object.freeze(identify(record));
  };
  return captureVenueOperations({
    createAccount: ({ grant, application, now }) => call({ grant, scope: "accounts:create", method: "POST", path: "/v1/accounts", body: application, now }),
    getAccount: ({ grant, accountId, now }) => call({ grant, scope: "accounts:read", method: "GET", path: `/v1/accounts/${encodeURIComponent(accountId)}`, now }),
    updateAccount: ({ grant, accountId, patch, now }) => call({ grant, scope: "accounts:update", method: "PATCH", path: `/v1/accounts/${encodeURIComponent(accountId)}`, body: patch, now }),
    uploadDocument: ({ grant, accountId, document, now }) => call({ grant, scope: "documents:write", method: "POST", path: `/v1/accounts/${encodeURIComponent(accountId)}/documents`, body: document, now }),
    listFundingWallets: ({ grant, accountId, now }) => call({ grant, scope: "wallets:read", method: "GET", path: `/v1/accounts/${encodeURIComponent(accountId)}/wallets`, now }),
  });
}
