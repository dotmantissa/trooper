import { createHash } from 'node:crypto';
import {
  CHAIN_ID, CHALLENGE_PROFILE, PROFILE,
  type Address, type Anchor, type Bundle, type Decimal, type Hex, type Inclusion, type Position,
  type Quota, type Receipt, type Scenario, type Snapshot, type Spec, type Transaction,
} from './types.js';

export class InputError extends Error {}

type Parser<Value> = (value: unknown, label: string) => Value;
type Shape = Record<string, Parser<unknown>>;

function invalid(label: string): never {
  throw new InputError(`Invalid ${label}.`);
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(label);
  return value as Record<string, unknown>;
}

function shape<Fields extends Shape>(fields: Fields): Parser<{ [Key in keyof Fields]: ReturnType<Fields[Key]> }> {
  return (value, label) => {
    const input = object(value, label);
    const keys = Object.keys(fields);
    if (keys.length !== Object.keys(input).length || keys.some((key) => !Object.hasOwn(input, key))) invalid(label);
    return Object.fromEntries(keys.map((key) => [key, fields[key]!(input[key], `${label}.${key}`)])) as {
      [Key in keyof Fields]: ReturnType<Fields[Key]>;
    };
  };
}

function oneOf<const Value extends string | number>(...choices: Value[]): Parser<Value> {
  return (value, label) => choices.includes(value as Value) ? value as Value : invalid(label);
}

function nullable<Value>(parse: Parser<Value>): Parser<Value | null> {
  return (value, label) => value === null ? null : parse(value, label);
}

function list<Value>(parse: Parser<Value>, max: number): Parser<Value[]> {
  return (value, label) => {
    if (!Array.isArray(value) || value.length > max) invalid(label);
    return value.map((item) => parse(item, label));
  };
}

function roleMap<Value>(parse: Parser<Value>): Parser<Record<string, Value>> {
  return (value, label) => {
    const entries = Object.entries(object(value, label));
    if (entries.length > 32) invalid(label);
    return Object.fromEntries(entries.map(([key, item]) => [identifier(key, label), parse(item, label)]));
  };
}

const identifier: Parser<string> = (value, label) => {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(value) || Object.hasOwn(Object.prototype, value)) invalid(label);
  return value;
};

function hex(pattern: RegExp): Parser<Hex> {
  return (value, label) => {
    if (typeof value !== 'string' || !pattern.test(value)) invalid(label);
    return value.toLowerCase() as Hex;
  };
}

export const address: Parser<Address> = hex(/^0x[\da-f]{40}$/i);
export const hash = hex(/^0x[\da-f]{64}$/i);
const data = hex(/^0x(?:[\da-f]{2}){0,4096}$/i);
const txType = hex(/^0x(?:0|[1-9a-f][\da-f]?)$/i);
const boolean: Parser<boolean> = (value, label) => typeof value === 'boolean' ? value : invalid(label);
const uint: Parser<Decimal> = (value, label) => {
  if (typeof value !== 'string' || !/^\d{1,78}$/.test(value)) invalid(label);
  const number = BigInt(value);
  if (number >= 2n ** 256n) invalid(label);
  return number.toString() as Decimal;
};
const positiveInt: Parser<number> = (value, label) => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) invalid(label);
  return value;
};
const timestamp: Parser<string> = (value, label) => {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) invalid(label);
  return value;
};
const note: Parser<string> = (value, label) => {
  if (typeof value !== 'string' || !/^[ -~]{1,240}$/.test(value)) invalid(label);
  return value;
};

const parseScenario: Parser<Scenario> = shape({
  id: identifier, senderRole: identifier, target: address, calldata: data, valueWei: uint,
  expectedExecution: oneOf('success', 'app-revert', 'sponsor-rejection'),
  expectedFeeSource: oneOf('sponsor', 'sender'), maxQuotaDebitWei: nullable(uint),
  protectedRoles: list(identifier, 32),
});
const specShape: Parser<Spec> = shape({
  schemaVersion: oneOf(1), chainId: oneOf(CHAIN_ID), profileId: oneOf(PROFILE.id, CHALLENGE_PROFILE.id),
  contracts: shape({ sponsor: address, registry: address }), roles: roleMap(address),
  cases: list(parseScenario, 64), comparison: oneOf('native-gas-buffer'),
  confirmationPolicy: shape({ minConfirmations: positiveInt }),
});

export function parseSpec(value: unknown): Spec {
  const spec = specShape(value, 'manifest');
  const profile = spec.profileId === CHALLENGE_PROFILE.id ? CHALLENGE_PROFILE : PROFILE;
  if (spec.contracts.sponsor !== profile.sponsor || spec.contracts.registry !== profile.registry) invalid('profile contracts');
  const roles = Object.values(spec.roles);
  if (!roles.length || new Set(roles).size !== roles.length || !spec.cases.length ||
      new Set(spec.cases.map((scenario) => scenario.id)).size !== spec.cases.length) invalid('manifest roles or cases');
  for (const scenario of spec.cases) {
    if (!Object.hasOwn(spec.roles, scenario.senderRole) ||
        new Set(scenario.protectedRoles).size !== scenario.protectedRoles.length ||
        scenario.protectedRoles.some((role) => role === scenario.senderRole || !Object.hasOwn(spec.roles, role))) {
      invalid('manifest case roles');
    }
  }
  return spec;
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  return `{${Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
}

export function specDigest(spec: Spec): string {
  return createHash('sha256').update(canonicalJson(parseSpec(spec))).digest('hex');
}

const anchor: Parser<Anchor> = shape({ hash, number: uint });
const position: Parser<Position> = shape({ block: anchor, index: uint });
const transactionFields = {
  hash, position, chainId: positiveInt, type: txType, sender: address, target: nullable(address),
  calldata: data, valueWei: uint, nonce: uint, payer: nullable(address), emptyPayerData: nullable(boolean),
  gasLimit: uint, maxFeePerGas: nullable(uint), maxPriorityFeePerGas: nullable(uint),
};
const transaction: Parser<Transaction> = shape(transactionFields);
const challengeTransaction: Parser<Transaction> = shape({ ...transactionFields, emptyAccessList: nullable(boolean) });
const receiptFields = {
  txHash: hash, position, type: txType, sender: address, target: nullable(address), status: oneOf('0', '1'),
  payer: nullable(address), gasUsed: uint, effectiveGasPrice: uint,
};
const receipt: Parser<Receipt> = shape(receiptFields);
const reservation = shape({ sender: address, nonce: uint, reservedWei: uint, remainingWei: uint });
const challengeReceipt: Parser<Receipt> = shape({ ...receiptFields, reservations: nullable(list(reservation, 64)) });
const inclusion: Parser<Inclusion> = shape({ hash, number: uint, parentHash: hash, transactions: list(hash, 32768), noSystemTransfers: nullable(boolean) });
const quota: Parser<Quota> = shape({ remainingWei: uint, period: uint });
const challengeQuota: Parser<Quota> = shape({ remainingWei: uint, granted: boolean });
const snapshotFields = { block: anchor, balances: roleMap(nullable(uint)), lockedBalanceWei: nullable(uint), senderCodeEmpty: nullable(boolean) };
const snapshot: Parser<Snapshot> = shape({ ...snapshotFields, quotas: roleMap(nullable(quota)) });
const challengeSnapshot: Parser<Snapshot> = shape({
  ...snapshotFields, quotas: roleMap(nullable(challengeQuota)), profileCodeMatches: nullable(boolean),
});
const bundleFields = {
  schemaVersion: oneOf(1), specDigest: (value, label) => typeof value === 'string' && /^[a-f\d]{64}$/.test(value) ? value : invalid(label),
  caseId: identifier, chainId: oneOf(CHAIN_ID), profileId: oneOf(PROFILE.id, CHALLENGE_PROFILE.id), capturedAt: timestamp,
  source: oneOf('public-historical', 'challenge-live', 'synthetic'), provenance: note, txHash: hash,
  parent: nullable(anchor), inclusion: nullable(inclusion), head: nullable(anchor),
} satisfies Shape;
const bundleShape: Parser<Bundle> = shape({
  ...bundleFields, transaction: nullable(transaction), receipt: nullable(receipt),
  state: shape({ before: nullable(snapshot), after: nullable(snapshot) }),
});
const challengeBundleShape: Parser<Bundle> = shape({
  ...bundleFields, transaction: nullable(challengeTransaction), receipt: nullable(challengeReceipt),
  state: shape({ before: nullable(challengeSnapshot), after: nullable(challengeSnapshot) }),
});

export function parseBundle(value: unknown): Bundle {
  const parse = object(value, 'bundle').profileId === CHALLENGE_PROFILE.id ? challengeBundleShape : bundleShape;
  return parse(value, 'bundle');
}
