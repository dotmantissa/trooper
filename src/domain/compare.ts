import { compatibleAnchors } from './anchors.js';
import { assertion, evaluateCase, verdict } from './evaluate.js';
import { CHALLENGE_PROFILE, type Assertion, type Bundle, type EvidenceMode, type Report, type Spec } from './types.js';

function continuousChallengeState(baseline: Bundle, candidate: Bundle, senderRole: string, protectedRoles: string[]): boolean {
  const before = baseline.state.after;
  const after = candidate.state.before;
  return !!before && !!after && before.balances[senderRole] != null && before.balances[senderRole] === after.balances[senderRole] &&
    [senderRole, ...protectedRoles].every((role) => {
      const previous = before.quotas[role];
      const current = after.quotas[role];
      return previous && current && 'granted' in previous && 'granted' in current && previous.granted === current.granted &&
        previous.remainingWei === current.remainingWei;
    });
}

export function compareCases(spec: Spec, candidate: Bundle, baseline: Bundle | null = null, evidenceMode: EvidenceMode = 'offline'): Report {
  const candidateResult = evaluateCase(spec, candidate);
  const baselineResult = baseline ? evaluateCase(spec, baseline) : null;
  let comparison: Assertion | null = null;
  let code = candidateResult.exitCode;
  if (baseline && baselineResult) {
    const anchorsAgree = compatibleAnchors([baseline, candidate]) !== null;
    const rules = spec.cases.find((scenario) => scenario.id === candidate.caseId);
    const previous = baseline.transaction;
    const current = candidate.transaction;
    const baselineQuota = rules && baseline.state.before?.quotas[rules.senderRole];
    const candidateQuota = rules && candidate.state.before?.quotas[rules.senderRole];
    const challenge = spec.profileId === CHALLENGE_PROFILE.id;
    const profileContinuity = challenge ? rules && previous && current &&
      previous.type === '0x53' && previous.emptyAccessList === true && current.emptyAccessList === true &&
      previous.emptyPayerData === true && current.emptyPayerData === true && BigInt(current.nonce) === BigInt(previous.nonce) + 1n &&
      baselineResult.measures.actualFeeSource === 'sponsor' && candidateResult.measures.actualFeeSource === 'sponsor' &&
      candidateResult.assertions.every((check) => check.id === 'QUOTA_BUDGET' || check.verdict === 'PASS') &&
      continuousChallengeState(baseline, candidate, rules.senderRole, rules.protectedRoles) :
      baselineQuota && candidateQuota && 'period' in baselineQuota && 'period' in candidateQuota && baselineQuota.period === candidateQuota.period;
    const comparable = anchorsAgree && baselineResult.exitCode === 0 && rules && previous && current &&
      candidate.caseId === baseline.caseId && candidate.specDigest === baseline.specDigest &&
      candidateResult.measures.execution === 'success' && baselineResult.measures.execution === 'success' &&
      baselineResult.measures.quotaDebitWei !== null && candidateResult.measures.quotaDebitWei !== null &&
      profileContinuity &&
      candidate.txHash !== baseline.txHash && BigInt(current.position.block.number) > BigInt(previous.position.block.number) &&
      BigInt(current.nonce) > BigInt(previous.nonce) && previous.type === current.type && previous.payer === current.payer &&
      previous.sender === current.sender && previous.target === current.target && previous.calldata === current.calldata &&
      previous.valueWei === current.valueWei && previous.maxFeePerGas !== null && previous.maxPriorityFeePerGas !== null &&
      previous.maxFeePerGas === current.maxFeePerGas && previous.maxPriorityFeePerGas === current.maxPriorityFeePerGas &&
      previous.gasLimit !== current.gasLimit;
    const continuity = challenge ? 'continuous anchored role state and consecutive nonces' : 'the same observed quota period';
    comparison = assertion(candidate, 'COMPARABILITY', comparable ? 'PASS' : 'INCONCLUSIVE', comparable ?
      `Passing baseline and later candidate have the same successful intent, payer and fee caps with ${continuity}; gas limits differ.` :
      !anchorsAgree ? 'Baseline and candidate claim conflicting block anchors.' :
        `Expected a passing baseline and a later, distinct same-intent success with ${continuity} and a different gas setting.`,
    'same intent; different gas limits', previous && current ? `${previous.gasLimit} → ${current.gasLimit}` : null, ['transaction']);
    comparison.evidence.push({ txHash: baseline.txHash, blockHash: baseline.inclusion?.hash ?? null, source: 'baseline transaction' });
    if (!comparable) code = 2;
  }
  return {
    schemaVersion: 1, caseId: candidate.caseId, evidenceMode, verdict: verdict(code), exitCode: code,
    candidate: candidateResult, baseline: baselineResult, comparison, issues: [],
  };
}
