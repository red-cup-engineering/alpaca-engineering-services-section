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

The independent daily scan joins the SEC exchange directory with twelve
quarters of [XBRL frames](https://www.sec.gov/search-filings/edgar-application-programming-interfaces).
It measures year-over-year sales growth and operating margin changes.
Eligible companies have at least $10 million of quarterly sales in both
periods, absolute margins at most one and sales growth no larger than 100%.
The frozen model estimates next quarter's change in margin. Frames can
include later revisions, so historical forecast errors are descriptive.
The upper and lower forecast groups form a deployment-level IEX test panel
if a market-data subscription is configured. Public USD crypto pairs provide
an independent continuous simulation with a 25 basis point cost assumption
per side. Neither test portfolio can send orders.

The customer paper experiment selects up to 32 issuers by quarterly sales
among positive margin forecasts. It records the exact panel, measures the
largest opening lag versus SPY in the 10 AM New York hour and verifies the
selected asset. It checks recent news, issuer 8-K and amendment metadata,
and item 2.02 at the decision cutoff. The experiment scores a 30-minute
forecast against later IEX quotes for the stock and SPY. One basis point
on each side is a simulation assumption. Changing the experiment invalidates
old test-order approval.
