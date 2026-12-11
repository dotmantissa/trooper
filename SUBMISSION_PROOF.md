# Trooper Submission Proof

**Pharos Atlantic Step 2 · Track 2: Preflight Guard / Monitor (SDK or CLI).** Trooper verifies both quota exercises against ChallengeSponsor and blocks a release that consumes too much quota even though the application succeeds. No frontend, contract deployment, signer, or reviewer wallet is required. No entry has been filed.

## Network and Initial State

On December 11, 2026, the enrolled BYO wallets passed `./lab preflight` using the [Step 2 starter `v0.20.0`](https://github.com/code-tsao/pharos-sponsored-tx-challenge-starter-kit/releases/tag/v0.20.0) at `9e5d8d65ab04525ca082cc3f1d99bc3fba689e9d`. The preflight at head `34393335` confirmed the roles and unpaused sponsor. The reviewed network is Atlantic (`688689`), with [ChallengeSponsor](https://atlantic.pharosscan.xyz/address/0xfa219F1493D5ee63cEbC266327E40F0A299D431B), [ReferenceApp](https://atlantic.pharosscan.xyz/address/0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983), and registry `0x6971878d08a820dcd2ac83a879752788ade4f6c5`.

The [parent snapshot before the first boundary](proof/c-budget-decline.json) anchors these values at block `34393551`, hash `0xc8df36b041fceb9f2a1183f9f7c87c875d2a41ecd7a73f8abe7055892765dcc6`. `eth_getBalance` reads ordinary balances; `granted(address)` and `remainingBudgetWei(address)` read sponsorship policy. The registry reported `409.996129296 PROS` locked through `lockedBalanceOf(address)` at the same anchor.

| Account | Public address | Native PROS | Granted | ChallengeSponsor quota (PROS) |
| --- | --- | ---: | --- | ---: |
| A — experiments | `0x3f388c8b0ca54fe96ee101fc41fbb1009d40e3af` | 0.0035 | yes | 0.02 |
| B — clean control | `0xa04fc4eb49d125c51204699438cf5eaf51cb3c39` | 0.0005 | yes | 0.01 |
| C — zero-quota control | `0x3726b8bca5edac6a9193d0854e6fb31c42666b72` | 0.0025 | no | 0 |

## Live Step 2 Evidence

The [pinned judging instructions](https://github.com/code-tsao/pharos-sponsored-tx-challenge-starter-kit/blob/9e5d8d65ab04525ca082cc3f1d99bc3fba689e9d/README.md#2-run--complete-your-boundary-verification-katas-challenges) require two boundaries plus B's sponsored success. Both starter exercises reported `allPassed: true`, and each of the five confirmed captures passes Trooper. Use the first two rows as the submitted boundaries and the third as the control. Exercise 02 reused exercise 01's B receipt.

| Case | Receipt block | Quota before → after (PROS) | Actual fee (PROS) |
| --- | --- | --- | --- |
| [C: zero-budget decline](proof/c-budget-decline.json), status `0x0` | [34393552](https://atlantic.pharosscan.xyz/tx/0x9f3eaa22d54f7013b3c23b15c62579bf86dcb374b5107033614f3fcfdcf4c728) | 0 → 0 | 0.000029108, sender |
| [A: disallowed-value decline](proof/a-call-decline.json), status `0x0` | [34393564](https://atlantic.pharosscan.xyz/tx/0x681e972a56995d72a1fd75073acdb79835ac1598b4acbff1d181d0ed048c2b59) | 0.02 → 0.02 | 0.000027399, sender |
| [B: clean sponsored control](proof/b-control.json), status `0x1` | [34393584](https://atlantic.pharosscan.xyz/tx/0x566e0ff8a2f30483153fad8a80bcdcc9f3639bd77ca0937c8c8893a1223fa352) | 0.01 → 0.00946523 | 0.000034266, sponsor |
| [A: approved sponsorship, app reverted](proof/a-app-revert.json), status `0x0` | [34393768](https://atlantic.pharosscan.xyz/tx/0xf15aec9151cc8fffa3511690e6b935a3ead3db5a2d1f062d90cdde607a87916d) | 0.02 → 0.0185 | 0.000034233, sponsor |
| [A: ordinary self-paid call](proof/a-ordinary-call.json), status `0x1` | [34393784](https://atlantic.pharosscan.xyz/tx/0x9883a2a179fc3ca122520918490446c3c7d056c02ffceefa35f6e087839d5e33) | 0.0185 → 0.0185 | 0.000029938, sender |

The `0x0` declines did not reserve quota and the senders paid. In contrast, A's approved `run(0)` also has status `0x0`, but its receipt retained a matching `QuotaReserved` log. It used **0.0015 PROS of quota** while the sponsor paid **0.000034233 PROS** (`gasUsed × effectiveGasPrice`). B's observed quota stayed unchanged at the exercise 02 anchors. Each capture includes the canonical block anchors, transaction and receipt, full role snapshots, pinned code checks, and the matched reservation records. Fee attribution reconciles sender and registry balances only in isolated one-transaction blocks, never from a shared vault delta alone.

## Live Release Regression

Before the first comparison transaction, [`specs/release.json`](specs/release.json) fixed the onboarding quota ceiling at **600000000000000 wei (0.0006 PROS)** per call. Its canonical SHA-256 digest is `04524eb38c6471babd85de7da8c2890f14ef51dc31348f0d33a31d27f985df9c`. The budget supports at least 33 such calls from the initial 0.02 PROS allocation if each call stays within the limit.

Both transactions are approved native `0x53` calls from A to `ReferenceApp.run(1)`, with zero value, empty payer data and access list, a 10 gwei max fee and zero priority fee. The starter preview estimated 44,564 gas. The test changes only the gas limit, using consecutive nonces `3` and `4`. No additional B control or C transaction was sent.

| Run | Receipt block | Gas limit | Observed quota debit | Sponsor-paid fee | Gate |
| --- | --- | ---: | ---: | ---: | --- |
| [Baseline](proof/baseline.json) | [34396933](https://atlantic.pharosscan.xyz/tx/0x1f5051197d3c44d968df4e27b0b1ec20cdacdb17ea49573f65750d7a8cb2d04d) | 54,000 | 0.00054 PROS | 0.000034266 PROS | `PASS` |
| [Candidate](proof/candidate.json) | [34397209](https://atlantic.pharosscan.xyz/tx/0xf1b84c07f5a86b4a91ec133310ead641cf48a2e7da73ee63082e0de3f172ee5b) | 72,000 | 0.00072 PROS | 0.000034266 PROS | `QUOTA_BUDGET: FAIL` |

Both receipts show success with 34,266 gas at 1 gwei effective gas price. A's remaining quota goes from `0.0185` to `0.01796` to `0.01724 PROS`; B's `0.00946523 PROS` and C's zero quota are unchanged at the observed anchors. A receipt-only check would pass both releases. Trooper blocks the candidate because the observed reservation is **20% over the reviewed ceiling**, not because the app reverted or the sponsor paid more.

## Reproduce the Decision

Use Node.js 22 or later. The reviewer command checks the ordered boundary/control evidence and the expected release failure. It reads only the checked-in evidence unless `--rpc` is supplied. No transaction replay, starter checkout, credentials, or consent to sign is needed.

```bash
npm ci --ignore-scripts
npm run build
npm run verify:submission

export TROOPER_RPC_URL=https://atlantic.dplabs-internal.com
npm run verify:submission -- --rpc

node dist/cli.js gate --spec specs/release.json \
  --baseline proof/baseline.json --candidate proof/candidate.json --rpc --format json
```

The first reviewer run reports `Submission evidence: PASS (offline)`; the RPC run must report `Submission evidence: PASS (rpc-checked)`. The direct gate prints a `FAIL` report and exits `1` by design; `COMPARABILITY` and all candidate checks except `QUOTA_BUDGET` pass. Omit `--rpc` from the gate to exercise the same decision on the checked-in data. Reviewers can substitute a compatible historical Atlantic provider. RPC agreement is not a cryptographic proof. The narrower [`verify-proof.mjs`](scripts/verify-proof.mjs) still supports receipt-and-order checks for other boundary pairs; it does not verify attribution.

## File the Submission

Publish a credential-free commit and verify it from a fresh checkout. Submit by **Sat Dec 19, 2026 at 23:59 UTC+8 (15:59 UTC / 16:59 WAT)** using the [submission form](https://forms.gle/MZh3wVj4VYKg8qb36). Use the registered team name and Discord/Telegram handles, select **Preflight Guard / Monitor (SDK or CLI)**, and enter Account B `0xa04fc4eb49d125c51204699438cf5eaf51cb3c39`. Provide the public repository URL pinned to the full proof commit SHA. Link this document at that SHA, or paste the first two boundary receipt links and B control from the evidence table. Review the attestations about keeping credentials out of the repository and letting Pharos merge accepted code with credit.

Draft for **What Did You Build?**:

> Trooper is a read-only CLI and CI release gate for native gas sponsorship on Pharos Atlantic. It separates upfront gas budget, observed quota debit, and actual fee payment. Two live ReferenceApp calls both succeed, but the higher gas limit consumes 0.00072 PROS of quota and fails the same 0.0006 PROS release rule that passes the baseline. Reviewers can verify the release pair, two sponsor-decline boundaries, and the clean B control without a wallet or signing keys.

## Reproducible public observation

- [Transaction](https://atlantic.pharosscan.xyz/tx/0x7f9b0055212889cdd540fb1db1447d04dc5d8b8faf3164985537b8f6cf9b7e84), chain `688689`, block `34095652`, index `0`, one transaction in the block.
- Native type `0x53`; successful empty zero-value self-call to a code-free sender. The transaction and receipt name the same FaucetSponsor. The sender's ordinary balance was zero at both anchors.
- `allowanceOf(address)` returned `10000000000000000` wei before and `9900000000000000` wei after, both in period `20794`: a debit of `100000000000000` wei.
- `lockedBalanceOf(address)` returned `999999158179000000000` wei before and `999999099449000000000` wei after: a debit of `58730000000000` wei, matching `58730` gas at `1000000000` wei per gas. This is isolated-block reconciliation, not a decoded event or trace.

The checked-in [capture](fixtures/public/faucet-warmup.json) records the parent, inclusion, and observed head hashes. The raw methods and pinned addresses are documented in the challenge starter's [network config](https://github.com/code-tsao/pharos-sponsored-tx-challenge-starter-kit/blob/346396f2ab46307b3e85ca72882ca5aad05f5413/config.atlantic.json) and [read interfaces](https://github.com/code-tsao/pharos-sponsored-tx-challenge-starter-kit/blob/346396f2ab46307b3e85ca72882ca5aad05f5413/lib/forensics.mjs). The log emitted by the sponsor is not used to determine authorization, quota or settlement.

After `npm ci` and `npm run build` with Node.js 22 or later:

```bash
node dist/cli.js gate --spec specs/faucet.json \
  --candidate fixtures/public/faucet-warmup.json --format json

TROOPER_RPC_URL=https://atlantic.dplabs-internal.com \
  node dist/cli.js gate --spec specs/faucet.json \
  --candidate fixtures/public/faucet-warmup.json --rpc --format json
```

Expected: both exit `0` with `PASS`. Only the second reports `rpc-checked` when the provider reproduces the supplied data. It was verified against the Atlantic endpoint on December 7, 2026. A reviewer can substitute a separate compatible historical RPC provider via `TROOPER_RPC_URL`.
