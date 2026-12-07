export const CHAIN_ID = 688689;
export const PROFILE = {
  id: 'atlantic-faucet-v1',
  sponsor: '0x0873e89858d3b08da1b7bd63a8846a12ffdb1356',
  registry: '0x6971878d08a820dcd2ac83a879752788ade4f6c5',
  allowance: '0xbfd2385e',
  lockedBalance: '0x59355736',
} as const;

export type Address = `0x${string}`;
export type Hex = `0x${string}`;
export type Decimal = `${bigint}`;
export type Execution = 'success' | 'app-revert' | 'sponsor-rejection';
export type FeeSource = 'sponsor' | 'sender';

export interface Scenario {
  id: string;
  senderRole: string;
  target: Address;
  calldata: Hex;
  valueWei: Decimal;
  expectedExecution: Execution;
  expectedFeeSource: FeeSource;
  maxQuotaDebitWei: Decimal | null;
  protectedRoles: string[];
}

export interface Spec {
  schemaVersion: 1;
  chainId: typeof CHAIN_ID;
  profileId: typeof PROFILE.id;
  contracts: { sponsor: Address; registry: Address };
  roles: Record<string, Address>;
  cases: Scenario[];
  comparison: 'native-gas-buffer';
  confirmationPolicy: { minConfirmations: number };
}

export interface Anchor {
  hash: Hex;
  number: Decimal;
}

export interface Position {
  block: Anchor;
  index: Decimal;
}

export interface Transaction {
  hash: Hex;
  position: Position;
  chainId: number;
  type: Hex;
  sender: Address;
  target: Address | null;
  calldata: Hex;
  valueWei: Decimal;
  nonce: Decimal;
  payer: Address | null;
  emptyPayerData: boolean | null;
  gasLimit: Decimal;
  maxFeePerGas: Decimal | null;
  maxPriorityFeePerGas: Decimal | null;
}

export interface Receipt {
  txHash: Hex;
  position: Position;
  type: Hex;
  sender: Address;
  target: Address | null;
  status: '0' | '1';
  payer: Address | null;
  gasUsed: Decimal;
  effectiveGasPrice: Decimal;
}

export interface Inclusion extends Anchor {
  parentHash: Hex;
  transactions: Hex[];
  noSystemTransfers: boolean | null;
}

export interface Quota {
  remainingWei: Decimal;
  period: Decimal;
}

export interface Snapshot {
  block: Anchor;
  balances: Record<string, Decimal | null>;
  quotas: Record<string, Quota | null>;
  lockedBalanceWei: Decimal | null;
  senderCodeEmpty: boolean | null;
}

export type Source = 'public-historical' | 'challenge-live' | 'synthetic';

export interface Bundle {
  schemaVersion: 1;
  specDigest: string;
  caseId: string;
  chainId: typeof CHAIN_ID;
  profileId: typeof PROFILE.id;
  capturedAt: string;
  source: Source;
  provenance: string;
  txHash: Hex;
  transaction: Transaction | null;
  receipt: Receipt | null;
  parent: Anchor | null;
  inclusion: Inclusion | null;
  head: Anchor | null;
  state: { before: Snapshot | null; after: Snapshot | null };
}

export type Verdict = 'PASS' | 'FAIL' | 'INCONCLUSIVE';
export type ExitCode = 0 | 1 | 2;
export type EvidenceMode = 'offline' | 'rpc-checked' | 'rpc-unverified';
export interface Assertion {
  id: string;
  verdict: Verdict;
  expected: string | null;
  observed: string | null;
  reason: string;
  evidence: { txHash: Hex; blockHash: Hex | null; source: string }[];
}

export interface Measures {
  declaredPayer: Address | null;
  receiptPayer: Address | null;
  authorization: 'corroborated' | 'unresolved';
  execution: Execution | null;
  actualFeeSource: FeeSource | null;
  maxGasBudgetWei: Decimal | null;
  quotaDebitWei: Decimal | null;
  receiptFeeWei: Decimal | null;
  settledFeeWei: Decimal | null;
}

export interface Evaluation {
  caseId: string;
  txHash: Hex;
  source: Source;
  verdict: Verdict;
  exitCode: ExitCode;
  assertions: Assertion[];
  measures: Measures;
}

export interface Report {
  schemaVersion: 1;
  caseId: string | null;
  evidenceMode: EvidenceMode;
  verdict: Verdict;
  exitCode: ExitCode;
  candidate: Evaluation | null;
  baseline: Evaluation | null;
  comparison: Assertion | null;
  issues: { kind: string; reason: string }[];
}
