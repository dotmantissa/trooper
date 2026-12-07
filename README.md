# Trooper

Trooper checks native gas sponsorship on Pharos Atlantic (`688689`). Give it a reviewed manifest and a confirmed transaction capture. It verifies the expected execution, attributes the fee when the evidence supports it, and blocks a release when the observed sponsor quota debit exceeds the budget. It can compare a baseline and a candidate that both succeeded. Trooper has no signer, wallet, broadcast path, or runtime dependencies.

**Verified scope:** the Atlantic FaucetSponsor profile and one [public historical transaction](SUBMISSION_PROOF.md#reproducible-public-observation). The over-budget candidate below is synthetic. The live comparison, assigned-account boundaries, and Account B control have **not** been collected; see [evidence status](SUBMISSION_PROOF.md).

## Quickstart

Requires Node.js ≥22 and npm. This run needs no account keys or RPC endpoint.

```bash
npm ci
npm run build

node dist/cli.js gate --spec specs/faucet.json \
  --candidate fixtures/public/faucet-warmup.json

node dist/cli.js gate --spec specs/faucet.json \
  --baseline fixtures/public/faucet-warmup.json \
  --candidate fixtures/synthetic/over-budget.json --format json
```

The first command passes. The second exits `1` on `QUOTA_BUDGET` despite both receipts recording success in the supplied data:

| Evidence | Maximum gas budget | Observed quota debit | Attributed fee settlement |
| --- | ---: | ---: | ---: |
| Public warmup | 100,000,000,000,000 wei | 100,000,000,000,000 wei | 58,730,000,000,000 wei |
| Synthetic candidate | 150,000,000,000,000 wei | 150,000,000,000,000 wei | 58,730,000,000,000 wei |

The fixture uses an observed quota debit equal to the maximum gas budget. Trooper does not assume those values are always equal or infer the fee from the allowance delta.

## Capture and gate

```text
trooper capture --spec FILE --case ID --tx HASH --out FILE
trooper gate --spec FILE --candidate FILE [--baseline FILE] [--rpc] [--format human|json]
```

Run `node dist/cli.js` in place of `trooper` from a checkout. `capture` takes an existing transaction hash, validates inclusion and confirmation depth, and writes normalized evidence to a **new** file. It does not decide whether the application passed. Unavailable state reads are stored as `null`, not zero. `gate` selects the case from the candidate bundle; provide `--baseline` to require a passing, comparable baseline. JSON mode emits a versioned report to stdout and keeps errors on stderr.

| Gate exit | Meaning |
| --- | --- |
| `0` | Every required assertion passes. |
| `1` | A supported assertion fails. Unrelated incomplete assertions are still reported. |
| `2` | Evidence is insufficient, invalid, incomparable, or unavailable, with no verified failure for the requested gate. Also used for usage errors. |

Copy [`specs/faucet.json`](specs/faucet.json) to define a reviewed rule. The schema pins the Atlantic profile and contracts, role addresses, per-case sender/target/calldata/value, expected execution and fee source, optional quota ceiling, protected roles, and confirmation depth. Captures bind to the SHA-256 digest of normalized JSON with recursively sorted object keys. Wei and block positions are decimal strings in JSON; arithmetic uses `bigint`. A digest binds the rules but does **not** authenticate observations.

## Independent RPC verification

Use a compatible historical endpoint in `TROOPER_RPC_URL`. HTTPS is required except on loopback. Trooper does not put the endpoint or provider error bodies into a capture or report.

```bash
export TROOPER_RPC_URL=https://atlantic.dplabs-internal.com

node dist/cli.js capture --spec specs/faucet.json --case quota-budget \
  --tx 0x7f9b0055212889cdd540fb1db1447d04dc5d8b8faf3164985537b8f6cf9b7e84 \
  --out warmup-capture.json

node dist/cli.js gate --spec specs/faucet.json \
  --candidate fixtures/public/faucet-warmup.json --rpc --format json
```

Without `--rpc`, the gate checks the supplied data only. With `--rpc`, it independently rebuilds the observations, checks each claimed head and canonical block anchor, and distinguishes `RPC_MISMATCH` from `RPC_UNAVAILABLE`. An unavailable read cannot corroborate a supplied value. Synthetic evidence is not eligible for independent verification. `rpc-checked` means agreement with the configured provider, not a cryptographic state proof; use a separately configured provider when reviewing a release.

### Attribution limits

- The supported reconciliation is a successful `0x53` transaction with empty payer data, an empty zero-value self-call to a code-free sender, and a single-transaction block without observed system transfers. The envelope and receipt must name the pinned sponsor; an unchanged ordinary sender balance and a registry debit matching a positive receipt fee corroborate actual payment. Trooper does not decode logs to infer payment.
- Quota comes from same-period FaucetSponsor `allowanceOf(address)` reads at the parent and inclusion blocks. Protected-role checks concern those anchors only. `lockedBalanceOf(address)` supplies the registry observation. The adapter uses checked block heights for `eth_call` because Atlantic returned latest state for object-form contract-call tags. Ordinary balance and code reads try hash anchors, falling back to checked heights on explicit unsupported parameters. Canonical hashes are checked before and after state reads.
- A pair must have the same case, call, sender, payer, fee caps and observed quota period, with a later included candidate and different gas limit. The gate cannot prove who ran each transaction, what commit produced it, or that unobserved state stayed unchanged between runs.
- Missing receipts, ambiguous payer, quota resets, and shared blocks are not evidence of a passing sponsorship assertion. This version does not classify app reverts, included sponsor rejection, self-paid fallback, or TargetedSponsor calls. It does not support production networks.

## Development and release

Run `npm run typecheck` and `npm test`. The tests use checked-in fixtures and local mocked RPC; they do not contact Atlantic. `src/domain/` owns the wire format and deterministic verdicts, `src/rpc/` owns provider reads, and the CLI connects these layers.

The [offline CI workflow](.github/workflows/ci.yml) uses no credentials. The [promotion example](examples/github-actions/promote.yml) is inactive until installed. To use it, commit `specs/release.json` and `proof/baseline.json` to a protected default branch, copy the example into `.github/workflows/`, and configure a protected `release-verification` environment with independently managed `TROOPER_RPC_URL`. Restrict that environment to the default branch and require a reviewer. The reviewer approves the candidate commit and transaction hash as belonging to the intended run. The job fetches only `proof/candidate.json` from that commit and requires a passing `rpc-checked` report; it never checks out or executes candidate code. Make this gate required in your release process separately.
