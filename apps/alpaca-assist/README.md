# Alpaca ASSIST

This application uses the shared ASSIST authentication, session, chat and MCP
implementation and `@red-cup-engineering/alpaca-engine` for brokerage operations.
The financial fleet uses that same engine. There is no browser credential store
or separate ASSIST trading implementation.

Run `scripts/financial-assist alpaca` from the computer systems section
using Node 24, or `npm start` here with installed dependencies. A TLS proxy
must preserve the `alpaca.assist.561.group` Host header when forwarding to
`127.0.0.1:$PORT`. Register `https://alpaca.assist.561.group/oauth/google/callback`
with Google.

Use separate absolute private directories for `ALPACA_ASSIST_STATE_ROOT`,
`ALPACA_ASSIST_BROKERAGE_ROOT` and `ALPACA_ASSIST_CUSTODY_ROOT`. Supply
`ALPACA_ASSIST_OWNER_EMAIL`, `ALPACA_ASSIST_GOOGLE_CLIENT_ID`,
`ALPACA_ASSIST_GOOGLE_CLIENT_SECRET`, a random `ALPACA_ASSIST_SESSION_SECRET`
of at least 32 characters and a separate `ALPACA_ASSIST_SEAL_KEY` containing
32 random bytes in base64. Keep both keys stable across restarts.
`ALPACA_ASSIST_MEMBER_EMAILS` is optional.

Admission and brokerage authority are separate. Each verified Google subject
selects one private `AlpacaAssistBinding` in the engine state root. The binding
names an existing principal contract and revocable authority grant. Multiple
people can have separate bindings, including separate paper and live accounts.
Neither an email address nor a chat argument chooses a brokerage principal.

After creating the principal's contract and grant through the engine's existing
custody providers, the host administrator binds or switches a Person with:

```sh
alpaca-engine --state-root "$ALPACA_ASSIST_BROKERAGE_ROOT" \
  --custody-root "$ALPACA_ASSIST_CUSTODY_ROOT" \
  --bind-person GOOGLE_SUBJECT --contract CONTRACT_REFERENCE \
  --authority-grant GRANT_REFERENCE
```

Use the stable subject from verified Google admission records, never an email
substitute. The command checks current contract/grant ownership, atomically
replaces only that Person's binding, and creates no trading authority. Grant
revocation remains effective immediately. Broker credentials belong only in
engine custody; session and seal keys belong in the host credential service.

An unconnected Person can sign in and see an explicit disconnected state.
Account observations require current read scopes. Readiness and execution take
only an existing intent reference and resolve the current Person's contract and
grant on every call. Readiness submits no order. Execution can submit a real
order under that existing authority and reports pending reconciliation as pending.

Run `node --test test/*.test.mjs` with the selected production dependencies.
The HTTP tests use real ASSIST sessions and dispatch, replacing only Google
verification and broker transport. Tests never contact a brokerage account.

## Shared account observations

The engine resolves the current ASSIST binding, contract and grant for the
verified Google subject. The shared financial brokerage engine checks the
account, venue, scopes and expiration across account and position reads.
A replacement or revocation discards an in-flight result. The original
observation receipt remains in the private books. The dashboard tool also
returns common source references and coverage in `observation`.

The account fixtures live in the sibling `alpaca-engine` package. Run
`npm run test:account-observation` there with its dependencies installed.

The Alpaca engine uses one account reader and one receipt for both paper
onboarding and contracted accounts. The host supplies a customer-scoped
permission resolver for onboarding or contract and grant resolvers for
contracted reads. ASSIST supplies only the signed-in person's binding.
The paper permission lasts at most 15 minutes and confers no order rights.
Credentials are provisioned separately in custody.
