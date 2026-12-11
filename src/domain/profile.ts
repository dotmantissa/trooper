import { CHALLENGE_PROFILE, type Scenario, type Spec, type Transaction } from './types.js';

export function isDynamicFee(type: Transaction['type']): boolean {
  return type === '0x53' || type === '0x2';
}

export function isReferenceRun(calldata: string): boolean {
  return calldata.startsWith(CHALLENGE_PROFILE.runSelector) && calldata.length === 74;
}

export function supportedScenario(spec: Spec, scenario: Scenario): boolean {
  if (spec.profileId !== CHALLENGE_PROFILE.id) {
    return scenario.target === spec.roles[scenario.senderRole] && scenario.valueWei === '0' && scenario.calldata === '0x';
  }
  return (scenario.target === CHALLENGE_PROFILE.target && isReferenceRun(scenario.calldata)) ||
    (scenario.target === CHALLENGE_PROFILE.sponsor && scenario.valueWei === '0' && scenario.calldata.startsWith(CHALLENGE_PROFILE.willPaySelector));
}

export function matchesIntent(spec: Spec, scenario: Scenario, transaction: Transaction): boolean {
  return transaction.sender === spec.roles[scenario.senderRole] && transaction.target === scenario.target &&
    transaction.calldata === scenario.calldata && transaction.valueWei === scenario.valueWei;
}

export function supportedType(spec: Spec, scenario: Scenario, transaction: Transaction): boolean {
  if (spec.profileId === CHALLENGE_PROFILE.id) {
    return transaction.type === (scenario.target === CHALLENGE_PROFILE.sponsor ? '0x2' : '0x53');
  }
  return transaction.type === '0x53' && transaction.emptyPayerData !== false;
}
