# Trooper

Trooper is a read-only CLI and CI release gate for native gas sponsorship on Pharos Atlantic (`688689`). A transaction can succeed and still consume too much quota. Trooper checks confirmed transactions against a reviewed manifest and reports the upfront gas budget, quota debit, and actual gas payment separately. A release blocks on an over-budget debit or inconclusive evidence.

**Pharos Step 2, Track 2:** the [submission proof](SUBMISSION_PROOF.md) includes two verified isolation boundaries, a clean Account B control, both ledger-forensics receipts, and a same-intent release comparison on ChallengeSponsor. Reviewers need no wallet, keys, frontend, or deployment. Trooper has no broadcast path or runtime dependencies.

## Quickstart

Requires Node.js ≥22 and npm. This run needs no account keys or RPC endpoint.

```bash
npm ci --ignore-scripts
npm run build
npm run verify:submission
```

The reviewer command exits `0` only if all five exercise checks pass, the release pair is comparable, and the candidate fails exactly the intended quota assertion. Run the release decision itself to see the failing CI exit code:

```bash
node dist/cli.js gate --spec specs/release.json \
  --baseline proof/baseline.json --candidate proof/candidate.json
```

Both calls succeed and the sponsor pays `0.000034266 PROS` for each. The candidate raises its gas limit from `54000` to `72000`, so the observed quota debit rises from `0.00054` to `0.00072 PROS`, exceeding the reviewed `0.0006 PROS` ceiling. The gate exits `1` with `QUOTA_BUDGET: FAIL` even though the actual fee is unchanged.

## Capture and gate

```text
trooper capture --spec FILE --case ID --tx HASH --out FILE
trooper gate --spec FILE --candidate FILE [--baseline FILE] [--rpc] [--format human|json]
```

Run `node dist/cli.js` in place of `trooper` from a checkout. `capture` takes an existing transaction hash, validates inclusion and confirmation depth, and writes normalized evidence to a **new** file. It does not decide whether the application passed. Unavailable state reads are stored as `null`, not zero. `gate` selects the case from the candidate bundle; provide `--baseline` to require a passing, comparable baseline. The CLI and submission reviewer read regular UTF-8 JSON files up to 4 MiB. JSON mode emits a versioned report to stdout and keeps errors on stderr.

| Gate exit | Meaning |
| --- | --- |
| `0` | Every required assertion passes. |
| `1` | A supported assertion fails. Unrelated incomplete assertions are still reported. |
| `2` | Evidence is insufficient, invalid, incomparable, or unavailable, with no verified failure for the requested gate. Also used for usage errors. |

See [`specs/release.json`](specs/release.json) for ChallengeSponsor and [`specs/faucet.json`](specs/faucet.json) for FaucetSponsor. A manifest pins the Atlantic profile and contracts, role addresses, per-case sender/target/calldata/value, expected execution and fee source, optional quota ceiling, protected roles, and confirmation depth. Captures bind to the SHA-256 digest of normalized JSON with recursively sorted object keys. Wei and block positions are decimal strings in JSON; arithmetic uses `bigint`. A digest binds the rules but does **not** authenticate observations.

## Independent RPC verification

Use a compatible historical endpoint in `TROOPER_RPC_URL`. HTTPS is required except on loopback. Trooper does not put the endpoint or provider error bodies into a capture or report.

```bash
export TROOPER_RPC_URL=https://atlantic.dplabs-internal.com
npm run verify:submission -- --rpc

node dist/cli.js capture --spec specs/release.json --case b-control \
  --tx 0x566e0ff8a2f30483153fad8a80bcdcc9f3639bd77ca0937c8c8893a1223fa352 \
  --out b-control-recapture.json
```

Without `--rpc`, the gate checks the supplied data only. With `--rpc`, it independently rebuilds the observations, checks each claimed head and canonical block anchor, and distinguishes `RPC_MISMATCH` from `RPC_UNAVAILABLE`. Checks involving more than one capture use separate RPC deadlines and recheck their anchors after all captures are read. The seven-receipt submission check can take a few minutes on the public RPC. An unavailable read cannot corroborate a supplied value. Synthetic evidence is not eligible for independent verification. `rpc-checked` means agreement with the configured provider, not a cryptographic state proof; use a separately configured provider when reviewing a release.

### Attribution limits

- **ChallengeSponsor:** the adapter checks pinned runtime bytecode and receipt-bound `QuotaReserved` logs against `granted(address)` and `remainingBudgetWei(address)` at the parent and inclusion blocks. It distinguishes an included sponsor decline, an approved `ReferenceApp.run(0)` revert, a sponsored success, and the ordinary `willPay` diagnostic. A reservation proves neither successful app execution nor fee settlement on its own.
- **FaucetSponsor:** the legacy profile supports an empty, zero-value native self-call to a code-free sender and reads same-period `allowanceOf(address)`. The [public warmup](SUBMISSION_PROOF.md#reproducible-public-observation) and synthetic over-budget fixture remain separate from entrant proof.
- **Fee attribution:** a code-free sender and a single-transaction block without observed system transfers are required. The ordinary balance and registry `lockedBalanceOf(address)` reconcile separately with `gasUsed × effectiveGasPrice`. Contract calls use checked block heights; balance and code reads prefer hash anchors. Canonical hashes are checked before and after state reads. Missing or contradictory evidence is not proof that the sponsor paid.
- **Comparison:** both transactions must succeed with the same call, sender, payer, and fee caps and agree on any shared block anchors. Native sponsored and type `0x2` envelopes require both fee caps; an included receipt must report positive gas used. ChallengeSponsor also requires empty payer data and access lists, consecutive nonces, and continuous observed role quotas and sender balance. The gate does not prove facts between state anchors or bind a transaction to a source commit. TargetedSponsor, arbitrary apps, and production networks are out of scope.

## Development and release

Run `npm run typecheck` and `npm test`. The tests use checked-in fixtures and local mocked RPC; they do not contact Atlantic. `src/domain/` owns the wire format and deterministic verdicts, `src/rpc/` owns provider reads, and the CLI connects these layers.

The [offline CI workflow](.github/workflows/ci.yml) uses no credentials. The [promotion example](examples/github-actions/promote.yml) is inactive until installed. To use it, commit `specs/release.json` and `proof/baseline.json` to a protected default branch, copy the example into `.github/workflows/`, and configure a protected `release-verification` environment with independently managed `TROOPER_RPC_URL`. Restrict that environment to the default branch and require a reviewer. The reviewer approves the candidate commit and transaction hash as belonging to the intended run. The job fetches only `proof/candidate.json` from that commit and requires a passing `rpc-checked` report; it never checks out or executes candidate code. Make this gate required in your release process separately.
