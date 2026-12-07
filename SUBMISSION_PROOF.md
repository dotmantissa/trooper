# Evidence status

Trooper independently reproduced one public FaucetSponsor warmup on Pharos Atlantic. It is not an entrant transaction. The synthetic quota failure tests the gate, not the network. No challenge submission has been filed.

| Challenge artifact | Status |
| --- | --- |
| Assigned accounts, reference app/profile, organizer-approved experiment, and cutoff timezone | Not confirmed |
| Live same-intent baseline/candidate or approved funding-path fallback | Not collected |
| Two organizer-accepted receipt-bearing boundary cases | Not collected |
| Initial account/quota snapshots and final sponsored Account B control | Not collected |

Completing the challenge proof requires the authorized public account assignments and accepted case definitions, a verified profile for those calls, and independently reproducible transaction hashes and state. The current adapter cannot classify sponsored app reverts or included rejections. A public warmup, an admission rejection without a receipt, or a fabricated candidate does not replace any required case.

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
