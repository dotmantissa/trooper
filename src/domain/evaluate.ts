import { observeChallenge } from './challenge.js';
import { matchesIntent, supportedScenario, supportedType } from './profile.js';
import { CHALLENGE_PROFILE, type Anchor, type Assertion, type Bundle, type Decimal, type Evaluation, type ExitCode, type Measures, type Spec, type Verdict } from './types.js';
import { specDigest } from './wire.js';

export function exitCode(assertions: Assertion[]): ExitCode {
  if (assertions.some((assertion) => assertion.verdict === 'FAIL')) return 1;
  return assertions.some((assertion) => assertion.verdict === 'INCONCLUSIVE') ? 2 : 0;
}

export function verdict(code: ExitCode): Verdict {
  return code === 0 ? 'PASS' : code === 1 ? 'FAIL' : 'INCONCLUSIVE';
}

export function sameAnchor(left: Anchor, right: Anchor): boolean {
  return left.hash === right.hash && left.number === right.number;
}

export function assertion(bundle: Bundle, id: string, status: Verdict, reason: string,
  expected: string | null = null, observed: string | null = null, sources: string[] = []): Assertion {
  return {
    id, verdict: status, reason, expected, observed,
    evidence: sources.map((source) => ({
      txHash: bundle.txHash,
      blockHash: source.startsWith('before:') ? bundle.parent?.hash ?? null : bundle.inclusion?.hash ?? null,
      source,
    })),
  };
}

export function inclusionIssue(bundle: Pick<Bundle, 'txHash' | 'transaction' | 'receipt' | 'parent' | 'inclusion' | 'head' | 'state'>,
  spec: Pick<Spec, 'chainId' | 'confirmationPolicy'>): string | null {
  const { transaction: tx, receipt, parent, inclusion, head, state } = bundle;
  if (!tx || !receipt || !parent || !inclusion || !head) return 'Confirmed transaction, receipt, parent, inclusion block and head are required.';
  if (tx.hash !== bundle.txHash || receipt.txHash !== bundle.txHash || tx.chainId !== spec.chainId ||
      !sameAnchor(tx.position.block, inclusion) || !sameAnchor(receipt.position.block, inclusion) ||
      tx.position.index !== receipt.position.index || inclusion.transactions[Number(tx.position.index)] !== tx.hash ||
      inclusion.transactions.lastIndexOf(tx.hash) !== Number(tx.position.index) ||
      tx.type !== receipt.type || tx.sender !== receipt.sender || tx.target !== receipt.target ||
      parent.hash !== inclusion.parentHash || BigInt(parent.number) + 1n !== BigInt(inclusion.number) ||
      parent.hash === inclusion.hash ||
      (head.number === inclusion.number && head.hash !== inclusion.hash) ||
      (head.number !== inclusion.number && (head.hash === inclusion.hash || head.hash === parent.hash))) {
    return 'Transaction, receipt, block membership or block anchors disagree.';
  }
  if (BigInt(receipt.gasUsed) > BigInt(tx.gasLimit) ||
      (tx.maxFeePerGas !== null && BigInt(receipt.effectiveGasPrice) > BigInt(tx.maxFeePerGas)) ||
      (tx.maxFeePerGas !== null && tx.maxPriorityFeePerGas !== null && BigInt(tx.maxPriorityFeePerGas) > BigInt(tx.maxFeePerGas))) {
    return 'Receipt gas or envelope fee caps contradict the transaction.';
  }
  if ((state.before && !sameAnchor(state.before.block, parent)) || (state.after && !sameAnchor(state.after.block, inclusion))) {
    return 'State reads are not bound to the expected parent and inclusion blocks.';
  }
  if (BigInt(head.number) - BigInt(inclusion.number) + 1n < BigInt(spec.confirmationPolicy.minConfirmations)) {
    return 'The observed head does not meet the reviewed confirmation depth.';
  }
  return null;
}

export function evaluateCase(spec: Spec, bundle: Bundle): Evaluation {
  const rules = spec.cases.find((scenario) => scenario.id === bundle.caseId);
  const assertions: Assertion[] = [];
  const measures: Measures = {
    declaredPayer: null, receiptPayer: null, authorization: 'unresolved', execution: null,
    actualFeeSource: null, maxGasBudgetWei: null, quotaDebitWei: null, receiptFeeWei: null, settledFeeWei: null,
  };
  const finish = (): Evaluation => {
    const code = exitCode(assertions);
    return { caseId: bundle.caseId, txHash: bundle.txHash, source: bundle.source, verdict: verdict(code), exitCode: code, assertions, measures };
  };
  const add = (...parameters: Parameters<typeof assertion> extends [Bundle, ...infer Rest] ? Rest : never): void => {
    assertions.push(assertion(bundle, ...parameters));
  };

  if (!rules || bundle.specDigest !== specDigest(spec) || bundle.chainId !== spec.chainId || bundle.profileId !== spec.profileId) {
    add('MANIFEST_BINDING', 'INCONCLUSIVE', 'Bundle does not bind to a case in the reviewed manifest.');
    return finish();
  }
  add('MANIFEST_BINDING', 'PASS', 'Bundle binds to the reviewed manifest.');
  const problem = inclusionIssue(bundle, spec);
  const { transaction: tx, receipt, inclusion, state: { before, after } } = bundle;
  if (problem || !tx || !receipt || !inclusion) {
    add('INCLUSION', 'INCONCLUSIVE', problem ?? 'Incomplete inclusion evidence.', null, null, ['receipt', 'block']);
    return finish();
  }
  add('INCLUSION', 'PASS', 'Receipt and block membership agree at the required confirmation depth.', null, null, ['receipt', 'block']);

  if (!matchesIntent(spec, rules, tx)) {
    add('INTENT', 'INCONCLUSIVE', 'The included call does not match the reviewed sender, target, calldata and value.', null, null, ['transaction']);
    return finish();
  }
  add('INTENT', 'PASS', 'The included call matches the reviewed intent.', null, null, ['transaction']);
  measures.declaredPayer = tx.payer;
  measures.receiptPayer = receipt.payer;
  measures.maxGasBudgetWei = tx.maxFeePerGas === null ? null : (BigInt(tx.gasLimit) * BigInt(tx.maxFeePerGas)).toString() as Decimal;
  const receiptFee = BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice);
  measures.receiptFeeWei = receiptFee.toString() as Decimal;

  const recordQuota = (quotaDelta: (role: string) => bigint | null, sources: string[]) => {
    const debit = quotaDelta(rules.senderRole);
    if (debit !== null && debit >= 0n) measures.quotaDebitWei = debit.toString() as Decimal;
    if (rules.maxQuotaDebitWei !== null) {
      add('QUOTA_BUDGET', measures.quotaDebitWei === null ? 'INCONCLUSIVE' :
        BigInt(measures.quotaDebitWei) <= BigInt(rules.maxQuotaDebitWei) ? 'PASS' : 'FAIL',
      measures.quotaDebitWei === null ? 'No attributable historical quota debit.' :
        'Observed quota debit compared with the reviewed ceiling.', rules.maxQuotaDebitWei, measures.quotaDebitWei, sources);
    }
    for (const role of rules.protectedRoles) {
      const delta = quotaDelta(role);
      add(`ISOLATION:${role}`, delta === null ? 'INCONCLUSIVE' : delta === 0n ? 'PASS' : 'FAIL',
        delta === null ? 'No comparable historical quota reads for the protected role.' :
          'Protected role quota change at the transaction state anchors.', '0', delta?.toString() ?? null, sources);
    }
  };

  if (spec.profileId === CHALLENGE_PROFILE.id) {
    if (!supportedScenario(spec, rules) || !supportedType(spec, rules, tx)) {
      add('PROFILE_SCOPE', 'INCONCLUSIVE', 'The call and transaction type are outside the pinned ChallengeSponsor profile.');
      return finish();
    }
    const observed = observeChallenge(tx, receipt, inclusion, before, after, rules.senderRole);
    const quotaReads = ['transaction', 'receipt:QuotaReserved', 'block', 'before:eth_getCode', 'after:eth_getCode',
      'before:remainingBudgetWei/granted', 'after:remainingBudgetWei/granted'];
    measures.authorization = observed.authorization;
    measures.execution = observed.execution;
    measures.actualFeeSource = observed.actualFeeSource;
    if (observed.actualFeeSource !== null) measures.settledFeeWei = measures.receiptFeeWei;
    add('EXECUTION', observed.execution === null ? 'INCONCLUSIVE' : observed.execution === rules.expectedExecution ? 'PASS' : 'FAIL',
      observed.executionReason, rules.expectedExecution, observed.execution, quotaReads);
    add('FEE_SOURCE', observed.actualFeeSource === null ? 'INCONCLUSIVE' : observed.actualFeeSource === rules.expectedFeeSource ? 'PASS' : 'FAIL',
      observed.feeReason, rules.expectedFeeSource, observed.actualFeeSource,
      [...quotaReads, 'before:eth_getBalance', 'after:eth_getBalance', 'before:lockedBalanceOf(address)', 'after:lockedBalanceOf(address)']);
    recordQuota(observed.quotaDelta, quotaReads);
    return finish();
  }

  if (receipt.status === '1' && tx.type === '0x53') measures.execution = 'success';
  add('EXECUTION', measures.execution === null ? 'INCONCLUSIVE' : measures.execution === rules.expectedExecution ? 'PASS' : 'FAIL',
    measures.execution === null ? 'This profile cannot classify a failed receipt or a non-native transaction.' : 'The native receipt records successful execution.',
    rules.expectedExecution, measures.execution, ['receipt']);

  const isolated = inclusion.transactions.length === 1 && inclusion.noSystemTransfers === true;
  const bareSelfCall = tx.sender === tx.target && tx.calldata === '0x' && tx.valueWei === '0' &&
    tx.emptyPayerData === true && before?.senderCodeEmpty === true && after?.senderCodeEmpty === true;
  const sponsorBound = tx.type === '0x53' && tx.payer === spec.contracts.sponsor && receipt.payer === spec.contracts.sponsor;
  const attributable = isolated && bareSelfCall && sponsorBound && measures.execution === 'success';
  if (sponsorBound && measures.execution === 'success') measures.authorization = 'corroborated';

  const settlementReads = ['transaction', 'receipt', 'block', 'before:eth_getBalance', 'after:eth_getBalance',
    'before:eth_getCode', 'after:eth_getCode', 'before:lockedBalanceOf(address)', 'after:lockedBalanceOf(address)'];
  const senderBefore = before?.balances[rules.senderRole];
  const senderAfter = after?.balances[rules.senderRole];
  const vaultBefore = before?.lockedBalanceWei;
  const vaultAfter = after?.lockedBalanceWei;
  const reconciled = attributable && senderBefore != null && senderAfter === senderBefore && vaultBefore != null && vaultAfter != null &&
    receiptFee > 0n && BigInt(vaultBefore) - BigInt(vaultAfter) === receiptFee;
  if (reconciled) {
    measures.actualFeeSource = 'sponsor';
    measures.settledFeeWei = measures.receiptFeeWei;
  }
  add('FEE_SOURCE', !reconciled ? 'INCONCLUSIVE' : rules.expectedFeeSource === 'sponsor' ? 'PASS' : 'FAIL',
    !isolated ? 'Block is shared or system transfers are not ruled out.' :
      !bareSelfCall ? 'Reconciliation requires an empty zero-value self-call to a code-free sender and empty payer data.' :
      !sponsorBound ? 'Transaction and receipt must both independently name the profile sponsor.' :
      !reconciled ? 'Settlement requires a positive receipt fee, an unchanged sender balance and a matching registry debit.' :
      'The isolated registry debit matches the receipt fee; the sender balance is unchanged.', rules.expectedFeeSource,
    measures.actualFeeSource, settlementReads);

  const quotaReads = ['transaction', 'receipt', 'block', 'before:eth_getCode', 'after:eth_getCode',
    'before:allowanceOf(address)', 'after:allowanceOf(address)'];
  const quotaDelta = (role: string): bigint | null => {
    const earlier = before?.quotas[role];
    const later = after?.quotas[role];
    return attributable && earlier && later && 'period' in earlier && 'period' in later && earlier.period === later.period ?
      BigInt(earlier.remainingWei) - BigInt(later.remainingWei) : null;
  };
  recordQuota(quotaDelta, quotaReads);
  return finish();
}
