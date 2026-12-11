import { CHALLENGE_PROFILE, type FeeSource, type Inclusion, type Measures, type Receipt, type Snapshot, type Transaction } from './types.js';

interface Observation extends Pick<Measures, 'authorization' | 'execution' | 'actualFeeSource'> {
  quotaDelta: (role: string) => bigint | null;
  executionReason: string;
  feeReason: string;
}

export function observeChallenge(tx: Transaction, receipt: Receipt, inclusion: Inclusion,
  before: Snapshot | null, after: Snapshot | null, senderRole: string): Observation {
  const unresolved = (reason: string): Observation => ({
    authorization: 'unresolved', execution: null, actualFeeSource: null, quotaDelta: () => null,
    executionReason: reason, feeReason: reason,
  });
  if (inclusion.transactions.length !== 1 || inclusion.noSystemTransfers !== true) {
    return unresolved('Reconciliation requires a single-transaction block without observed system transfers.');
  }
  if (before?.profileCodeMatches !== true || after?.profileCodeMatches !== true ||
      before.senderCodeEmpty !== true || after.senderCodeEmpty !== true) {
    return unresolved('The pinned contract code and code-free sender must be verified at both state anchors.');
  }
  const ledger = (role: string) => {
    const previous = before.quotas[role];
    const current = after.quotas[role];
    if (!previous || !current || !('granted' in previous) || !('granted' in current) || previous.granted !== current.granted ||
        (!previous.granted && (previous.remainingWei !== '0' || current.remainingWei !== '0'))) return null;
    return { before: BigInt(previous.remainingWei), after: BigInt(current.remainingWei), granted: previous.granted };
  };
  const sender = ledger(senderRole);
  const logs = receipt.reservations;
  const fee = BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice);
  if (!sender || !logs || fee <= 0n || BigInt(receipt.gasUsed) >= BigInt(tx.gasLimit)) {
    return unresolved('Positive, bounded receipt gas, complete reservation logs, and stable grant reads are required.');
  }
  const delta = sender.before - sender.after;
  const upfront = tx.maxFeePerGas === null ? null : BigInt(tx.maxFeePerGas) * BigInt(tx.gasLimit);
  const quotaDelta = (role: string): bigint | null => {
    const entry = ledger(role);
    return entry ? entry.before - entry.after : null;
  };
  const native = tx.type === '0x53' && tx.target === CHALLENGE_PROFILE.target &&
    tx.payer === CHALLENGE_PROFILE.sponsor && receipt.payer === CHALLENGE_PROFILE.sponsor;
  const ordinary = tx.type === '0x2' && tx.target === CHALLENGE_PROFILE.sponsor && tx.payer === null && receipt.payer === null;
  const reservation = logs.length === 1 ? logs[0] : null;
  const approved = native && tx.valueWei === '0' && tx.emptyPayerData === true && sender.granted &&
    reservation && reservation.sender === tx.sender && reservation.nonce === tx.nonce && delta > 0n && delta === upfront &&
    BigInt(reservation.reservedWei) === delta && BigInt(reservation.remainingWei) === sender.after;
  const denied = native && receipt.status === '0' && logs.length === 0 && delta === 0n &&
    (tx.valueWei !== '0' || (upfront !== null && sender.before < upfront));
  const zeroArgument = tx.calldata === CHALLENGE_PROFILE.runSelector + '0'.repeat(64);
  let execution: Observation['execution'];
  let authorization: Observation['authorization'];
  let expectedBearer: FeeSource;
  let executionReason: string;
  if (approved && ((receipt.status === '0') === zeroArgument)) {
    execution = zeroArgument ? 'app-revert' : 'success';
    authorization = 'corroborated';
    expectedBearer = 'sponsor';
    executionReason = 'The sender/nonce reservation and historical quota corroborate approval; the receipt records the ReferenceApp outcome.';
  } else if (denied) {
    execution = 'sponsor-rejection';
    authorization = 'declined';
    expectedBearer = 'sender';
    executionReason = 'A failing native receipt, unmet sponsor policy, absent reservation and unchanged quota corroborate an included decline.';
  } else if (ordinary && receipt.status === '1' && logs.length === 0 && delta === 0n) {
    execution = 'success';
    authorization = 'not-applicable';
    expectedBearer = 'sender';
    executionReason = 'The ordinary call completed without a sponsored reservation or quota debit.';
  } else {
    return unresolved('The receipt, sponsor identity, reservation and observed quota do not corroborate a supported outcome.');
  }

  const beforeBalance = before.balances[senderRole];
  const afterBalance = after.balances[senderRole];
  const senderDebit = beforeBalance != null && afterBalance != null ? BigInt(beforeBalance) - BigInt(afterBalance) : null;
  const vaultDebit = before.lockedBalanceWei !== null && after.lockedBalanceWei !== null ?
    BigInt(before.lockedBalanceWei) - BigInt(after.lockedBalanceWei) : null;
  const reconciled = expectedBearer === 'sponsor' ? senderDebit === 0n && vaultDebit === fee :
    senderDebit === fee && vaultDebit === 0n;
  return {
    authorization, execution, quotaDelta, executionReason, actualFeeSource: reconciled ? expectedBearer : null,
    feeReason: !reconciled ? 'The isolated sender and registry balance changes do not reconcile with the positive receipt fee.' :
      expectedBearer === 'sponsor' ? 'The isolated registry debit matches the receipt fee; the sender balance is unchanged.' :
        'The isolated sender debit matches the receipt fee; the sponsor vault is unchanged.',
  };
}
