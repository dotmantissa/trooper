# Evidence status

Trooper independently reproduced one public FaucetSponsor warmup on Pharos Atlantic. It is not an entrant transaction. The synthetic quota failure tests the gate, not the network. No challenge submission has been filed.

| Challenge artifact | Status |
| --- | --- |
| Assigned accounts, reference app/profile, organizer-approved experiment, and cutoff timezone | Not confirmed |
| Live same-intent baseline/candidate or approved funding-path fallback | Not collected |
| Two organizer-accepted receipt-bearing boundary cases | Not collected |
| Initial account/quota snapshots and final sponsored Account B control | Not collected |

Completing the challenge proof requires the authorized public account assignments and accepted case definitions, a verified profile for those calls, and independently reproducible transaction hashes and state. The current adapter cannot classify sponsored app reverts or included rejections. A public warmup, an admission rejection without a receipt, or a fabricated candidate does not replace any required case.

## Get the assigned setup

1. Open the [registration form](https://forms.gle/7hU3vY5B9r3NMEKi7). Enter the entrant or team name, [GitHub profile](https://github.com/dotmantissa), Discord and Telegram handles, then select **Receive address pack from Pharos**. The campaign also allows equivalent self-deployed test roles; use the assigned pack unless organizers confirm how to enter an equivalent B address in the form.
2. Ask in the [Pharos Discord](https://discord.com/invite/pharos) or [developer Telegram](https://t.me/+Gh9CDywdjfVmY2Jk):

   > I'm entering Track 2 with Trooper, a read-only sponsorship regression gate. Could you confirm the exact submission cutoff and timezone, the current Quickstart and TargetedSponsor/reference-app addresses and ABIs, and the authoritative historical quota and per-transaction settlement reads for the assigned pack? I plan to show an approved application revert plus a second confirmed, receipt-bearing case. Which second case is accepted if an isolation rejection never gets a receipt? Is a bounded two-run gas-buffer comparison on Account A permitted, and what limits and confirmation depth should I use?

The [challenge guide](https://daffy-helicona-72b.notion.site/Build-Gasless-on-Pharos-Developer-Challenge-42be6346f1e880538bc4d1da4389ca72) requires two confirmed boundary receipts and a separate successful B control. The live comparison is Trooper's product demonstration, not a substitute for those three receipts. The pinned starter lists TargetedSponsor's `sponsoredTarget(address)` but not a remaining-quota read for that profile. Do not reuse FaucetSponsor's `allowanceOf(address)` or infer payment from a shared vault delta.

## Collect and validate proof

1. **Before spending quota:** On Atlantic, confirm the supplied contracts and historical reads using the approved setup. Record the initial public A/B/C addresses and balances, quota/period or round state, and sponsor registry balance with their block numbers, hashes and read sources. Reserve B for the final control. Keep keys and seed phrases only in the approved local signer.
2. **Run the approved cases:** Use the organizer's tooling outside Trooper. Record the application-revert receipt and the second approved boundary receipt. Preserve the evidence distinguishing sponsor approval, application outcome, fee source and each relevant quota change. If the live comparison is approved, freeze its budget before sending and collect two successful, same-intent runs with the reviewed difference. Run B's genuine sponsored application call last, and capture B's pre-control and post-control quota.
3. **Recheck:** Record explorer links, before/after balances and quota observations, and the settlement basis for each boundary and the control. Have a second reviewer reproduce the observations with an independent historical provider. The receipt verifier confirms the chain, canonical inclusion, assigned senders and B's ordering; it deliberately **does not** classify boundaries or prove settlement or quota. Those checks still need the organizer-confirmed profile and evidence.

After building, set `TROOPER_RPC_URL` and the shell variables to the organizer-provided public values and confirmed hashes:

```bash
node scripts/verify-proof.mjs \
  --a-address "$ACCOUNT_A" --b-address "$ACCOUNT_B" --c-address "$ACCOUNT_C" \
  --sponsor "$SPONSOR" --boundary "$BOUNDARY_ONE_TX" --boundary "$BOUNDARY_TWO_TX" \
  --b-control "$B_CONTROL_TX" --confirmations "$CONFIRMATIONS"
```

## File the submission

Replace the status table with the actual verified proof, include exact reproduction commands, and push a credential-free public commit. In the [submission form](https://forms.gle/MZh3wVj4VYKg8qb36), enter the registered identity and handles, **Preflight Guard / Monitor (SDK or CLI)**, B's public address, and the repo URL with the full proof commit SHA. Link this document at that SHA, or provide the B control hash and both boundary proofs directly. Review the two attestations: no private keys or `.env` files in the repository, and permission for Pharos to merge accepted code with credit.

Draft for **What Did You Build?**:

> Trooper is a read-only release gate for native gas sponsorship on Pharos Atlantic. It checks confirmed transactions against a reviewed manifest, distinguishes the gas budget, observed quota debit, and attributed settlement, and blocks a release when an invariant fails or the evidence is incomplete.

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
