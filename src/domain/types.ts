export const CHAIN_ID = 688689;
export const PROFILE = {
  id: 'atlantic-faucet-v1',
  sponsor: '0x0873e89858d3b08da1b7bd63a8846a12ffdb1356',
  registry: '0x6971878d08a820dcd2ac83a879752788ade4f6c5',
  allowance: '0xbfd2385e',
  lockedBalance: '0x59355736',
} as const;

export const CHALLENGE_PROFILE = {
  id: 'atlantic-challenge-v1',
  sponsor: '0xfa219f1493d5ee63cebc266327e40f0a299d431b',
  registry: PROFILE.registry,
  target: '0x8c8bd92385a2945b1c9dc3e6e33b4b24e09c0983',
  remainingBudget: '0x41c354d9',
  granted: '0x85aa6e09',
  reservationTopic: '0x4efe7c07b1c032b2c32c584cfba83ea44201aebdfc312825258a9961cceba599',
  runSelector: '0xa444f5e9',
  willPaySelector: '0x1e0cf379',
  sponsorCodeSha256: '4f7d546551e1aab79d07f635ea592af0afa0618303da45c6e6f4e688f9f1a2c4',
  targetCodeSha256: '30ca36df6cc7cd725d64f5e983047b55d54d8990113b5ca5fb089fa98988edd3',
} as const;

export type Address = `0x${string}`;
export type Hex = `0x${string}`;
export type Decimal = `${bigint}`;
export type Execution = 'success' | 'app-revert' | 'sponsor-rejection';
export type FeeSource = 'sponsor' | 'sender';
export type ProfileId = typeof PROFILE.id | typeof CHALLENGE_PROFILE.id;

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
  profileId: ProfileId;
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
  emptyAccessList?: boolean | null;
  gasLimit: Decimal;
  maxFeePerGas: Decimal | null;
  maxPriorityFeePerGas: Decimal | null;
}

export interface Reservation {
  sender: Address;
  nonce: Decimal;
  reservedWei: Decimal;
  remainingWei: Decimal;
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
  reservations?: Reservation[] | null;
}

export interface Inclusion extends Anchor {
  parentHash: Hex;
  transactions: Hex[];
  noSystemTransfers: boolean | null;
}

export type Quota = { remainingWei: Decimal } & ({ period: Decimal } | { granted: boolean });

export interface Snapshot {
  block: Anchor;
  balances: Record<string, Decimal | null>;
  quotas: Record<string, Quota | null>;
  lockedBalanceWei: Decimal | null;
  senderCodeEmpty: boolean | null;
  profileCodeMatches?: boolean | null;
}

export type Source = 'public-historical' | 'challenge-live' | 'synthetic';

export interface Bundle {
  schemaVersion: 1;
  specDigest: string;
  caseId: string;
  chainId: typeof CHAIN_ID;
  profileId: ProfileId;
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
  authorization: 'corroborated' | 'declined' | 'not-applicable' | 'unresolved';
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
