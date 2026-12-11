import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compareCases } from '../dist/domain/compare.js';
import { evaluateCase } from '../dist/domain/evaluate.js';
import { CHALLENGE_PROFILE } from '../dist/domain/types.js';
import { parseBundle, parseSpec } from '../dist/domain/wire.js';
import { Atlantic } from '../dist/rpc/atlantic.js';

const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
const spec = parseSpec(read('specs/release.json'));
const load = (id) => read(`proof/${id}.json`);
const check = (report, id) => report.assertions.find((item) => item.id === id)?.verdict;
const mocked = (bundle) => ({ ...structuredClone(bundle), source: 'synthetic', provenance: 'Modified observation for a unit test.' });
const evaluate = (bundle) => evaluateCase(spec, parseBundle(bundle));

test('live exercise captures distinguish two declines, B control, approved app revert and ordinary call', () => {
  const cases = [
    ['c-budget-decline', 'declined', 'sponsor-rejection', 'sender', '0', '29108000000000'],
    ['a-call-decline', 'declined', 'sponsor-rejection', 'sender', '0', '27399000000000'],
    ['b-control', 'corroborated', 'success', 'sponsor', '534770000000000', '34266000000000'],
    ['a-app-revert', 'corroborated', 'app-revert', 'sponsor', '1500000000000000', '34233000000000'],
    ['a-ordinary-call', 'not-applicable', 'success', 'sender', '0', '29938000000000'],
  ];
  for (const [id, authorization, execution, actualFeeSource, quotaDebitWei, settledFeeWei] of cases) {
    const result = evaluate(load(id));
    assert.equal(result.exitCode, 0, id);
    assert.deepEqual(result.measures, {
      ...result.measures, authorization, execution, actualFeeSource, quotaDebitWei, receiptFeeWei: settledFeeWei, settledFeeWei,
    });
  }
});

test('missing or contradictory reservations cannot prove approval or turn a true app revert into a decline', () => {
  const revert = load('a-app-revert');
  for (const mutate of [
    (receipt) => { receipt.reservations = null; },
    (receipt) => { receipt.reservations = []; },
    (receipt) => { receipt.reservations.push(receipt.reservations[0]); },
    (receipt) => { receipt.reservations[0].sender = spec.roles.b; },
    (receipt) => { receipt.reservations[0].nonce = '0'; },
    (receipt) => { receipt.reservations[0].reservedWei = '1'; },
    (receipt) => { receipt.reservations[0].remainingWei = '1'; },
    (receipt) => { receipt.payer = spec.roles.a; },
  ]) {
    const bundle = mocked(revert);
    mutate(bundle.receipt);
    const result = evaluate(bundle);
    assert.equal(result.exitCode, 2, mutate.toString());
    assert.equal(result.measures.authorization, 'unresolved');
    assert.equal(result.measures.quotaDebitWei, null);
  }
  const decline = mocked(load('c-budget-decline'));
  decline.receipt.reservations = null;
  assert.equal(evaluate(decline).exitCode, 2);
});

test('wrong code, grant ambiguity or shared blocks make attribution inconclusive', () => {
  const control = load('b-control');
  for (const mutate of [
    (bundle) => { bundle.state.before.profileCodeMatches = false; },
    (bundle) => { bundle.state.after.profileCodeMatches = null; },
    (bundle) => { bundle.state.before.senderCodeEmpty = false; },
    (bundle) => { bundle.state.before.quotas.b.granted = false; },
    (bundle) => { bundle.inclusion.transactions.push('0x' + '1'.repeat(64)); },
    (bundle) => { bundle.inclusion.noSystemTransfers = null; },
  ]) {
    const bundle = mocked(control);
    mutate(bundle);
    const result = evaluate(bundle);
    assert.equal(result.exitCode, 2, mutate.toString());
    assert.equal(result.measures.actualFeeSource, null);
    assert.equal(result.measures.quotaDebitWei, null);
  }
});

test('reservation amount, receipt fee and actual settlement are independent', () => {
  const bundle = mocked(load('b-control'));
  bundle.state.after.lockedBalanceWei = bundle.state.before.lockedBalanceWei;
  const result = evaluate(bundle);
  assert.equal(result.exitCode, 2);
  assert.equal(check(result, 'EXECUTION'), 'PASS');
  assert.equal(check(result, 'QUOTA_BUDGET'), 'PASS');
  assert.equal(check(result, 'FEE_SOURCE'), 'INCONCLUSIVE');
  assert.equal(result.measures.quotaDebitWei, '534770000000000');
  assert.equal(result.measures.receiptFeeWei, '34266000000000');
  assert.equal(result.measures.settledFeeWei, null);
});

test('same-intent live successes isolate an observed quota regression', () => {
  const baseline = parseBundle(load('baseline'));
  const candidate = parseBundle(load('candidate'));
  const pair = compareCases(spec, candidate, baseline);
  assert.equal(pair.exitCode, 1);
  assert.equal(pair.comparison.verdict, 'PASS');
  assert.equal(pair.baseline.exitCode, 0);
  assert.deepEqual(pair.candidate.assertions.filter(({ verdict }) => verdict !== 'PASS').map(({ id, verdict }) => [id, verdict]),
    [['QUOTA_BUDGET', 'FAIL']]);
  assert.equal(pair.candidate.assertions.find(({ id }) => id === 'QUOTA_BUDGET').expected, '600000000000000');
  assert.equal(pair.baseline.measures.quotaDebitWei, '540000000000000');
  assert.equal(pair.candidate.measures.quotaDebitWei, '720000000000000');
  assert.equal(pair.baseline.measures.settledFeeWei, pair.candidate.measures.settledFeeWei);
});

test('pairs require one consistent set of block hashes and heights', () => {
  const baseline = load('baseline');
  const candidate = parseBundle(load('candidate'));
  const sharedHead = parseBundle(mocked({ ...baseline, head: candidate.head }));
  assert.equal(compareCases(spec, candidate, sharedHead).comparison.verdict, 'PASS');
  for (const head of [
    { ...baseline.head, number: candidate.parent.number },
    { ...baseline.head, hash: candidate.inclusion.hash },
  ]) {
    const conflicting = parseBundle(mocked({ ...baseline, head }));
    assert.equal(evaluateCase(spec, conflicting).exitCode, 0);
    const pair = compareCases(spec, candidate, conflicting);
    assert.equal(pair.exitCode, 2);
    assert.match(pair.comparison.reason, /conflicting block anchors/);
  }
});

test('changed observed role state, nonces, access lists and fee caps make plans incomparable', () => {
  const baseline = parseBundle(load('baseline'));
  const candidate = load('candidate');
  for (const mutate of [
    ({ transaction, receipt }) => {
      transaction.nonce = (BigInt(transaction.nonce) + 1n).toString();
      receipt.reservations[0].nonce = transaction.nonce;
    },
    ({ transaction }) => { transaction.emptyAccessList = false; },
    ({ transaction }) => { transaction.emptyPayerData = false; },
    ({ transaction }) => { transaction.maxPriorityFeePerGas = '1'; },
    ({ state }) => {
      state.before.quotas.b.remainingWei = state.after.quotas.b.remainingWei = '1';
    },
    ({ state }) => { state.before.balances.a = state.after.balances.a = '1'; },
    ({ state, receipt }) => {
      for (const snapshot of [state.before, state.after]) {
        snapshot.quotas.a.remainingWei = (BigInt(snapshot.quotas.a.remainingWei) + 1n).toString();
      }
      receipt.reservations[0].remainingWei = state.after.quotas.a.remainingWei;
    },
    (bundle) => {
      const number = BigInt(baseline.inclusion.number) + 1n;
      bundle.parent.number = bundle.state.before.block.number = (number - 1n).toString();
      bundle.inclusion.number = bundle.transaction.position.block.number = bundle.receipt.position.block.number =
        bundle.state.after.block.number = number.toString();
    },
  ]) {
    const altered = mocked(candidate);
    mutate(altered);
    const pair = compareCases(spec, parseBundle(altered), baseline);
    assert.equal(pair.exitCode, 2, mutate.toString());
    assert.equal(pair.comparison.verdict, 'INCONCLUSIVE');
  }
});

test('RPC decodes only canonical ChallengeSponsor reservation logs bound to the receipt', async () => {
  const { receipt } = load('b-control');
  const [reservation] = receipt.reservations;
  const qty = (value) => `0x${BigInt(value).toString(16)}`;
  const word = (value) => qty(value).slice(2).padStart(64, '0');
  const raw = {
    type: receipt.type, transactionHash: receipt.txHash, blockHash: receipt.position.block.hash,
    blockNumber: qty(receipt.position.block.number), transactionIndex: qty(receipt.position.index),
    from: receipt.sender, to: receipt.target, payer: receipt.payer, status: qty(receipt.status),
    gasUsed: qty(receipt.gasUsed), effectiveGasPrice: qty(receipt.effectiveGasPrice),
  };
  const log = {
    address: CHALLENGE_PROFILE.sponsor, transactionHash: raw.transactionHash, blockHash: raw.blockHash,
    blockNumber: raw.blockNumber, transactionIndex: raw.transactionIndex, removed: false,
    topics: [CHALLENGE_PROFILE.reservationTopic, '0x' + word(reservation.sender), '0x' + word(reservation.nonce)],
    data: '0x' + word(reservation.reservedWei) + word(reservation.remainingWei),
  };
  const decode = async (logs) => {
    const atlantic = new Atlantic({ read: async (method, params) => {
      assert.equal(method, 'eth_getTransactionReceipt');
      assert.deepEqual(params, [receipt.txHash]);
      return { ...raw, logs };
    } });
    return (await atlantic.receipt(receipt.txHash, spec.profileId)).reservations;
  };
  assert.deepEqual(await decode([log]), [reservation]);
  assert.deepEqual(await decode([{ ...log, address: spec.roles.a }]), []);
  for (const wrong of [{ removed: true }, { transactionIndex: '0x1' }, { transactionHash: raw.blockHash },
    { blockNumber: '0x1' }, { blockHash: raw.transactionHash }, { data: '0x' }, { topics: log.topics.slice(0, 2) }]) {
    assert.equal(await decode([{ ...log, ...wrong }]), null);
  }
  assert.equal(await decode(undefined), null);
});
