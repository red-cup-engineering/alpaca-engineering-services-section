# Alpaca configuration for ASSIST

See the [engineering guide](../../AGENTS.md) for product design, terminology and code ownership.

Run `PORT=8102 scripts/financial-assist web alpaca` from the computer systems section using Node 24.
Preserve the incoming Host header on HTTPS for `alpaca.assist.561.group`.
Register `https://alpaca.assist.561.group/oauth/google/callback`.
See the shared financial ASSIST runbook for login, storage and recovery.

Sign in and choose paper or live under Account.
Enter the matching [Trading API key ID and secret](https://docs.alpaca.markets/us/docs/authentication).
The Alpaca engine verifies the account ID and USD balances, positions,
up to 500 open orders and 100 recent fills.
ASSIST reports the most recent successful review, marks stale or partial coverage and retries failed reads.
The app displays broker restrictions, position concentration, and changes in cash, positions and orders.
It never sends a broker key to a chat model.

Live accounts have read access only.
On paper accounts, enable autonomous test orders in Account to let the worker trade eligible new forecasts.
Set a time-limited mandate with allocation, loss and whole-unit limits.
The worker uses fill-or-kill limits, checks the broker by client ID and attempts to exit at the horizon.
A halt or a missed fill can leave the share open.
Paper results exclude fees absent from the order response.
Review open positions at the broker before pausing, disabling or disconnecting.

The independent daily scan joins the SEC exchange directory with twelve quarters of [XBRL frames](https://www.sec.gov/search-filings/edgar-application-programming-interfaces).
It measures year-over-year sales growth and operating margin changes.
Eligible companies have at least $10 million of quarterly sales in both periods, absolute margins at most one and sales growth no larger than 100%.
The frozen model estimates next quarter's change in margin.
Frames can include later revisions, so historical forecast errors are descriptive.
The upper and lower forecast groups form a deployment-level IEX test panel
if a market-data subscription is configured.
Public USD crypto pairs provide an independent continuous simulation with a 25 basis point cost assumption per side.
Crypto never informs an equity order.

The customer paper experiment selects up to 32 issuers by quarterly sales among positive margin forecasts.
It records the exact panel, measures the largest opening lag versus SPY in the 10 AM New York hour and verifies the selected asset.
It checks recent news, issuer 8-K and amendment metadata,
and item 2.02 at the decision cutoff.
The experiment scores a 30-minute forecast against later IEX quotes for the stock and SPY.
One basis point on each side is a simulation assumption.
Account and shared trials must pass forward evaluation,
replication and shadow trading before the portfolio worker may use them.

## Issuer return observations

With a dedicated data subscription, the worker freezes up to 32 names at each end of the issuer screen before the next session.
It later requests [Alpaca daily bars](https://docs.alpaca.markets/us/reference/stockbars) using IEX, all adjustments and symbol remapping disabled.
The diagnostic uses the first following SPY session's open through the second session's close and deducts two basis points from each strategy and benchmark.
The worker keeps missing names, absent bars and changed listings in the report.
Provider adjustments can change over time.
Interpret this as a comparison using the exact vintage received, with a simplified cost assumption.
These observations do not grant order authority.

## Historical equity marks

Run `node research/quarterly-marks.mjs /tmp/assist-holdings --download` from this package.
Repeat without `--download` for an offline check.
Each accession, acceptance timestamp and XML digest is pinned in [the manifest](research/holdings-sources.json).
For example, the [December 2025 filing](https://www.sec.gov/Archives/edgar/data/36405/000003640526000070/0000036405-26-000070-index.html) identifies the Vanguard Total Stock Market Index Fund series.
Read the reporting periods and the dates the information actually became available separately.
Rebuild the bundled report with `--write` only for an intentional experiment revision.

One standalone benchmark ranks US long equity holdings by quarterly change in reported USD value per share.
It uses positive, unrestricted level-one marks, excludes ambiguous security IDs and waits one reporting quarter.
Selection sees only the first two of four consecutive disclosures.
Both must be public before the third quarter ends.
The third and fourth reports supply later marks.
The test compares the top tenth with the entire eligible group on the fraction rising more than 0.5 percent.
It includes the selected names in the benchmark and weights each quarter equally.

Missing marks and ratios outside (0.5, 2) are unresolved.
The uncertainty bounds assign opposite outcomes to uncertain selected and unselected names,
preserving their shared benchmark membership.
These bounds do not quantify sampling error.
Smaller splits can still contaminate results.
Fund holdings are a selected universe, prices lack dividend adjustments, and quarter-end marks cannot establish attainable fills.
No investment decision follows from this test.
It does not evaluate the operating margin model.

## Keyless daily stock prices

The scheduled worker reads the NAV history and public **Export All Holdings** files from the [Schwab U.S. Broad Market ETF](https://www.schwabassetmanagement.com/products/schb).
These are fund valuations.
It has no exchange quote, trade size, intraday time, halt status, opening price or guaranteed fill from these files.
Only the separately entitled IEX path can supply quotes for order research.

For a disclosed dollar balance `D` with portfolio weight `W`, a holding of `N` shares at weight `w` has an estimated USD price `D × w / (W × N)`.
Both weights must use the same units.
Compute cents with BigInt at both ends of each weight's rounding range.
Discard a mark if the results disagree.
A valid file has the expected date and columns, near-unit total weights, a usable cash anchor, at least 1,000 priced US equities
and at least 200 of the first 250 candidate values within 0.05 cents of a whole cent.
Store raw bytes and receipt times for offline replay.

Every four hours check for a new fund date.
Wait an hour after a calendar failure.
Retry a missing holdings file after fifteen minutes.
After two failures on an older date, break the study window before continuing.
Never skip a missing newest file.
Keep the original decision if the same date is republished.
A change to ticker, FIGI or listing exchange breaks the price series.
Quarantine moves beyond 30% on a measured leg.
These checks cannot reliably detect smaller splits, spinoffs, dividends or stale marks.
The fund's holdings change and omit many listed stocks.

The study in `stockStudy.research` ranks a stock panel separately from the intraday IEX experiments, issuer forecast and crypto simulation.
Only groups selected after initial collection and known before entry can add a forward observation.
The historical screen can generate and discard hypotheses.
It cannot verify order execution or total returns.

## Private IEX and delayed reference prices

Each connected account runs an independent one-hour study in addition to the reversal study.
At each scheduled tick it checks the broker clock
and reads IEX quotes for up to 100 names from both ends of the current issuer screen.
New groups require at least 75 minutes before the close.
Quotes, model state and forecasts are sealed under the account scope.
Only a paper mandate including one-hour equities can use these forecasts.
The deployment data key is independent of customer keys.
A private subscription never supplies shared reports or another account.

The public worker also checks the [SEC fails-to-deliver files](https://www.sec.gov/data-research/sec-markets-data/fails-deliver-data) every twelve hours.
It tests whether repeated inclusion in a file predicts a higher probability of a positive later price change after 20 basis points.
It matches CUSIP and ticker, skips two releases, compares first and last prior-session reference marks, and bounds missing and extreme outcomes.
These delayed, selected security marks include funds and exclude days without reported fails.
They are unsuitable for order placement.
Stored release bytes support replay and publication revisions remain distinct.

## Reported stock purchases and sales

The public worker samples the [latest daily EDGAR index](https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data)
and takes eight queued filings per cycle, retrying failures once.
The queue is restricted to the issuer panel.
The worker keeps the SEC acceptance stamp, observed time, security, transaction date, shares and price for [Form 4](https://www.sec.gov/files/form4.pdf) common stock purchases and sales.
The daily sample can skip intervening releases after prolonged downtime.
It excludes amendments, derivatives and transactions with unresolved security or price fields.

The first observed single-direction qualifying filing per issuer freezes the current quarterly forecast.
At the next panel change, compare realized year-over-year margin change less that forecast between buyers and sellers.
Only periods ending after the freeze qualify.
Track unmatched issuers.
Require at least twenty issuers in each group and at least 70% coverage before interpreting the difference.
Even a passing result is a candidate for replication.
This accounting diagnostic cannot authorize a trade.
