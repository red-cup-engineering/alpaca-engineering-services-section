# Alpaca ASSIST

Apply this guide to [Alpaca ASSIST](apps/alpaca-assist/README.md) and the
research, data and brokerage services that supply it.

Use the [shared engineering guide](https://github.com/red-cup-engineering/computer-systems-engineering-services-section/blob/main/AGENTS.md)
for product goals, terminology, programming conventions and ownership.
In a recursive checkout, use the version in the enclosing
`computer-systems-engineering-services-section`.

## Think in portfolios

An investor delegates the management of a portfolio. The central question
is how a proposed change improves that portfolio, given what the investor
already owns, the risks they accept and what it costs to trade. Model
keeping the current holdings and holding cash as explicit alternatives.

Keep four identities distinct. An issuer publishes reports. A security
confers rights in that issuer. A listing identifies a tradable instrument
at a particular time. An account owns positions. Preserve the identifiers
and the effective dates of the mappings between them. A ticker is a useful
display name that can change or be reused.

## Organize the work

- `apps/alpaca-assist/src/application.mjs` composes the application with
  ASSIST. The application supplies venue terminology, controls and studies.
- `markets.mjs` and `margin-search.mjs` in that directory own the shared
  market and issuer studies. `equity-study.mjs` and `issuer-filings.mjs`
  supply the separate account experiment. Document the population and
  access rights for every data set crossing between studies.
- `apps/alpaca-engine/` supplies account and venue capabilities.
  `apps/alpaca-assist/src/paper-orders.mjs` adapts the paper experiment.
  Keep authentication, venue transport and order identity with their
  respective owners. Express common accounting in the brokerage engine.

## Design a study from the outcome backward

For a finding such as rising operating margins, specify separately how
to measure the accounting change and how to test its value to investors.
The first comparison might score next quarter's margin against persistence.
The second needs prices available after disclosure, a tradable universe
as of that date, an investable benchmark, an exit rule and trading costs.
Carry both results forward with their own units and horizons.

Build time-aware joins. Track reporting period, publication, receipt and
revision separately. Define how a study handles splits, dividends,
delistings, missing marks, halts and market sessions. Keep asset classes
and feed coverage explicit in results.

A useful regression case starts with a filing amendment that arrives after
a decision. The original decision replays unchanged. The next decision
can use the new vintage. A position held through both remains one economic
exposure in the account ledger.
