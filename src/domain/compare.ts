import { assertion, evaluateCase, verdict } from './evaluate.js';
import type { Assertion, Bundle, EvidenceMode, Report, Spec } from './types.js';

export function compareCases(spec: Spec, candidate: Bundle, baseline: Bundle | null = null, evidenceMode: EvidenceMode = 'offline'): Report {
  const candidateResult = evaluateCase(spec, candidate);
  const baselineResult = baseline ? evaluateCase(spec, baseline) : null;
  let comparison: Assertion | null = null;
  let code = candidateResult.exitCode;
  if (baseline && baselineResult) {
    const rules = spec.cases.find((scenario) => scenario.id === candidate.caseId);
    const previous = baseline.transaction;
    const current = candidate.transaction;
    const baselineQuota = rules && baseline.state.before?.quotas[rules.senderRole];
    const candidateQuota = rules && candidate.state.before?.quotas[rules.senderRole];
    const comparable = baselineResult.exitCode === 0 && rules && previous && current &&
      candidate.caseId === baseline.caseId && candidate.specDigest === baseline.specDigest &&
      candidateResult.measures.execution === 'success' && baselineResult.measures.execution === 'success' &&
      baselineResult.measures.quotaDebitWei !== null && candidateResult.measures.quotaDebitWei !== null &&
      baselineQuota && candidateQuota && baselineQuota.period === candidateQuota.period &&
      candidate.txHash !== baseline.txHash && BigInt(current.position.block.number) > BigInt(previous.position.block.number) &&
      BigInt(current.nonce) > BigInt(previous.nonce) && previous.type === current.type && previous.payer === current.payer &&
      previous.sender === current.sender && previous.target === current.target && previous.calldata === current.calldata &&
      previous.valueWei === current.valueWei && previous.maxFeePerGas !== null && previous.maxPriorityFeePerGas !== null &&
      previous.maxFeePerGas === current.maxFeePerGas && previous.maxPriorityFeePerGas === current.maxPriorityFeePerGas &&
      previous.gasLimit !== current.gasLimit;
    comparison = assertion(candidate, 'COMPARABILITY', comparable ? 'PASS' : 'INCONCLUSIVE', comparable ?
      'Passing baseline and later candidate have the same successful intent, payer, fee caps and observed quota period; gas limits differ.' :
      'Expected a passing baseline and a later, distinct same-intent success in the same verified quota period, with only the gas setting changed.',
    'same intent; different gas limits', previous && current ? `${previous.gasLimit} → ${current.gasLimit}` : null, ['transaction']);
    comparison.evidence.push({ txHash: baseline.txHash, blockHash: baseline.inclusion?.hash ?? null, source: 'baseline transaction' });
    if (!comparable) code = 2;
  }
  return {
    schemaVersion: 1, caseId: candidate.caseId, evidenceMode, verdict: verdict(code), exitCode: code,
    candidate: candidateResult, baseline: baselineResult, comparison, issues: [],
  };
}
