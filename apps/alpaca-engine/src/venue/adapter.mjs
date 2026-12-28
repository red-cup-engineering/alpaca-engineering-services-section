import { reads } from '@red-cup-engineering/venue-algebra/account';
import { requireVenueGrant } from '@red-cup-engineering/venue-algebra/authority';
import { clean, rejectCredentials, identifyVenueRecord as identify, captureVenueOperations } from '@red-cup-engineering/venue-algebra/record';
export function createAlpacaAdapter({ product, baseUrl, authorityClient, recordReceipt }) {
  if (!["alpaca-connect", "alpaca-broker", "alpaca-trading-paper", "alpaca-trading-live"].includes(product) || typeof authorityClient?.authorizedRequest !== "function") throw new TypeError("alpaca-adapter-configuration-invalid");
  const tradingOrigin = {
    "alpaca-trading-paper": "https://paper-api.alpaca.markets/",
    "alpaca-trading-live": "https://api.alpaca.markets/",
  }[product];
  let origin;
  try { origin = new URL(baseUrl === undefined ? tradingOrigin : baseUrl); }
  catch { throw new TypeError("alpaca-adapter-base-url-invalid"); }
  if (tradingOrigin && origin.href !== tradingOrigin) throw new TypeError("trading-base-url-refused");
  const targetBaseUrl = origin.href;
  const call = async ({ grant, connection, accountReference, scope, method, path, body, operationAuthorizationReference, now = new Date().toISOString() }) => {
    if (connection) {
      if (!tradingOrigin || method !== "GET" || !Object.values(reads).some(read => read.scope === scope)
          || grant || connection.type !== "AccountReadConnection" || !connection.reference || connection.venue !== product)
        throw new TypeError("observation-authorization-refused");
    } else {
      rejectCredentials(body);
      requireVenueGrant(grant, product, [scope], Date.parse(now));
    }
    const expectedAccount = grant?.accountReference ?? accountReference;
    if ((grant && accountReference !== undefined && accountReference !== grant.accountReference)
        || (connection && scope !== reads.account.scope && !expectedAccount)) {
      throw new TypeError("principal-alpaca-observation-account-mismatch");
    }
    const authority = connection ? { observationAuthorizationReference: connection.reference } : ["alpaca-trading-paper", "alpaca-trading-live"].includes(product) ? { authorityGrantReference: grant.id, ...(operationAuthorizationReference ? { operationAuthorizationReference } : {}) } : { credentialReference: grant.credentialReference, scope };
    const response = await authorityClient.authorizedRequest({ ...authority, product, method, url: new URL(path, targetBaseUrl).toString(), body });
    if (!Number.isInteger(response?.status)) throw new TypeError("venue-response-invalid");
    // For a first paper reading the account GET establishes the ID. A
    // contracted read already knows it. Check either before reading positions.
    const payload = clean(response.body);
    let observedAccount;
    if (response.status >= 200 && response.status < 300 && (connection || (tradingOrigin && method === "GET"))) {
      if (scope === reads.account.scope) {
        observedAccount = payload?.id;
        if (typeof observedAccount !== "string" || !observedAccount.trim()
            || (expectedAccount && observedAccount !== expectedAccount)) {
          throw new TypeError("principal-alpaca-observation-account-mismatch");
        }
      } else if ([reads.positions.scope, reads.orders.scope, "activities:read"].includes(scope)) {
        const rows = path.startsWith("/v2/orders:by_client_order_id?") ? [payload] : payload;
        if (!expectedAccount || !Array.isArray(rows) || rows.some(row =>
          !row || typeof row !== "object" || Array.isArray(row)
          || (row.account_id != null && row.account_id !== expectedAccount))) {
          throw new TypeError("principal-alpaca-observation-account-mismatch");
        }
      }
    }
    const receiptBody = { type: "AlpacaVenueOperationReceipt", version: 1, product, ...(connection ? { connection: connection.reference } : { grant: grant.id }), scope, method, path,
      status: response.status, venueRequestId: response.headers?.["x-request-id"] ?? null, observedAt: now, payload, ...(observedAccount ? { accountReference: observedAccount } : {}),
      credentialsExported: false, authorityCustodyReceipt: response.authorityCustodyReceipt };
    const receipt = Object.freeze(identify(receiptBody));
    if (recordReceipt) await recordReceipt(receipt);
    return receipt;
  };
  return captureVenueOperations({
    [reads.account.method]: ({ grant, connection, accountReference, now }) => call({ grant, connection, accountReference, scope: reads.account.scope, method: "GET", path: product === "alpaca-broker" ? `/v1/trading/accounts/${encodeURIComponent(grant.accountReference)}/account` : "/v2/account", now }),
    [reads.positions.method]: ({ grant, connection, accountReference, now }) => call({ grant, connection, accountReference, scope: reads.positions.scope, method: "GET", path: product === "alpaca-broker" ? `/v1/trading/accounts/${encodeURIComponent(grant.accountReference)}/positions` : "/v2/positions", now }),
    [reads.fills.method]: ({ connection, accountReference, now }) => call({ connection, accountReference, scope: reads.fills.scope,
      method: "GET", path: "/v2/account/activities?activity_types=FILL&page_size=100&direction=desc", now }),
    [reads.orders.method]: ({ grant, connection, accountReference, now }) => call({ grant, connection, accountReference, scope: reads.orders.scope, method: "GET", path: "/v2/orders?status=open&limit=500", now }),
    getOrderByClientOrderId: ({ grant, clientOrderId, now }) => {
      if (typeof clientOrderId !== "string" || clientOrderId.length === 0 || clientOrderId.length > 128) throw new TypeError("client-order-id-required");
      return call({ grant, scope: reads.orders.scope, method: "GET", path: `/v2/orders:by_client_order_id?client_order_id=${encodeURIComponent(clientOrderId)}`, now });
    },
    listActivities: ({ grant, activityType = "FILL", orderId, pageToken, pageSize = 100, now }) => {
      if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new TypeError("activity-page-size-invalid");
      const query = new URLSearchParams({ activity_types: activityType });
      if (orderId !== undefined) {
        if (typeof orderId !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(orderId)) throw new TypeError("activity-order-id-invalid");
        query.set("order_id", orderId); query.set("page_size", String(pageSize)); query.set("direction", "asc");
        if (pageToken !== undefined) {
          if (typeof pageToken !== "string" || !pageToken.length || pageToken.length > 512) throw new TypeError("activity-page-token-invalid");
          query.set("page_token", pageToken);
        }
      } else if (pageToken !== undefined) throw new TypeError("activity-pagination-requires-order");
      return call({ grant, scope: "activities:read", method: "GET", path: `/v2/account/activities?${query}`, now });
    },
    listCryptoWallets: ({ grant, now }) => call({ grant, scope: "wallets:read", method: "GET", path: `/v1/accounts/${encodeURIComponent(grant.accountReference)}/wallets`, now }),
    placeOrder: ({ grant, order, operationAuthorizationReference, now }) => call({ grant, scope: product === "alpaca-trading-paper" ? "orders:paper" : "orders:live", method: "POST", path: product === "alpaca-broker" ? `/v1/trading/accounts/${encodeURIComponent(grant.accountReference)}/orders` : "/v2/orders", body: order, operationAuthorizationReference, now }),
    cancelOrder: ({ grant, orderId, operationAuthorizationReference, now }) => {
      if (!["alpaca-trading-paper", "alpaca-trading-live"].includes(product)) throw new TypeError("trading-order-cancellation-only");
      if (typeof orderId !== "string" || orderId.length === 0) throw new TypeError("order-id-required");
      return call({ grant, scope: product === "alpaca-trading-paper" ? "orders:paper" : "orders:live", method: "DELETE", path: `/v2/orders/${encodeURIComponent(orderId)}`, operationAuthorizationReference, now });
    },
  });
}
