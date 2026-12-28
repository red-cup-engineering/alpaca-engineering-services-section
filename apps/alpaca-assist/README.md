# Alpaca ASSIST

Run `PORT=8102 scripts/financial-assist alpaca` from the computer systems
section using Node 24. Preserve the incoming Host header on HTTPS for
`alpaca.assist.561.group`. Register `https://alpaca.assist.561.group/oauth/google/callback`.
See the shared financial ASSIST runbook for login, storage and recovery.

Sign in and choose paper or live under Account. Enter the matching
[Trading API key ID and secret](https://docs.alpaca.markets/us/docs/authentication).
The Alpaca engine verifies the account ID and USD balances, positions,
up to 500 open orders and 100 recent fills. ASSIST reports the most recent
successful review, marks stale or partial coverage and retries failed reads.
The app displays broker restrictions, position concentration, and changes in
cash, positions and orders. It never sends a broker key to a chat model.

Live accounts have read access only. On paper accounts, enable autonomous
test orders in Account to let the worker trade eligible new forecasts.
It uses one-share fill-or-kill limits, checks the broker by client ID and
attempts to exit at the horizon. A halt or a missed fill can leave the share
open. Paper results exclude fees absent from the order response. Review
open positions at the broker before pausing, disabling or disconnecting.

The scheduled study observes AAPL, AMD, JPM and MSFT during the 10 AM
New York hour and records the largest opening lag against SPY. It reads
asset status, contemporaneous news counts, SEC events and IEX quotes, tracks a later
entry quote and scores a 30-minute forecast against SPY. A one basis point
cost on each side is a simulation assumption. This fixed prospective sample
does not represent the entire equity market.

The [SEC submissions feed](https://www.sec.gov/search-filings/edgar-application-programming-interfaces)
runs every six hours without a customer key. It stores all four original
responses. At the decision cutoff the equity worker also requests the
selected issuer directly. Two binary features summarize the prior 72 hours,
presence of a Form 8-K or amendment and presence of item 2.02 in those
filings. The archive distinguishes SEC acceptance time from local receipt
time. Amendments are separate records. These are metadata signals only.
The study makes no claim about guidance language, sentiment or causality.
