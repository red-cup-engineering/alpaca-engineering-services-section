# Alpaca configuration for ASSIST

Use this guide for the [Alpaca configuration for ASSIST](src/assist/README.md) and
the services that supply its research, market data, and brokerage operations.

Read the [shared engineering guide](https://github.com/red-cup-engineering/computer-systems-engineering-services-section/blob/main/AGENTS.md).
If you checked out the entire project, use the copy in
`computer-systems-engineering-services-section`.

## Compare a trade with the alternatives

Check what the customer owns, how much risk they accept, and what
it costs to trade. Compare the proposed portfolio with keeping the
current holdings and with holding cash.

Keep four IDs and the dates their relationships took effect. The issuer
publishes reports. The security gives its holder rights in the issuer.
The listing tells you what could be traded at a given time. The account
holds the position. Use a ticker for display. A ticker can change or
refer to a different security later.

## Where to make changes

- `src/assist/configuration.mjs` supplies Alpaca terminology, controls
  and studies to ASSIST.
- In that directory, `markets.mjs` and `margin-search.mjs` run the
  shared studies. `equity-study.mjs` and `issuer-filings.mjs` support
  the separate account experiment. When studies share data, record
  who or what the data covers and who can read it.
- `apps/alpaca-engine/` handles account and broker operations.
  Use `src/assist/paper-orders.mjs` for paper orders.
  Reuse the services that handle authentication, requests, and order
  IDs. Put shared accounting rules in the brokerage engine.

## Test a finding

Suppose operating margins rose. First check whether your forecast of
next quarter's margin beats a forecast that the margin stays the same.
Then check whether someone could have earned money from that finding.

Use prices available after publication and securities someone could
trade then. Pick a benchmark they could invest in. Specify when to
exit and include trading costs. Give each result its own units and
time period.

Keep separate dates for the reporting period, publication, receipt,
and revision. Say which assets and feeds the study covers. Explain how
it handles splits, dividends, delistings, missing prices, trading halts,
and market hours.

Test a filing corrected after a decision. Replaying that decision must
give the original result. The next decision can use the correction.
Count a position held through both decisions only once in the ledger.
