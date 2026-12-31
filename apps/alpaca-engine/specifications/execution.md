# Alpaca execution

Paper and live execution providers resolve current contract, grant, and intent references, observe account capacity and resting orders, then place through the custody-bound venue adapter.
A stable broker client order ID prevents duplicate placements on retries.
Fills and account reconciliation remain explicit in the returned receipt.

Order construction comes from
`@red-cup-engineering/alpaca-engine/order`, also
used by credential custody to verify the exact authorized body.

Use `createAlpacaExecutionProvider` with the mode selected from the current contract, an execution-record resolver and a custody-bound adapter.
Both modes use the financial brokerage engine for account observations.
Before placement it reads account, positions and open orders in sequence.
After an order is observed it reads account and positions again.
Fill pagination tracks completeness separately.
Incomplete reads cannot certify reconciliation.

Run `npm run test:account-observation` with local package dependencies for offline fixtures.
The transport is simulated throughout.
