import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { compareCases } from '../dist/domain/compare.js';
import { evaluateCase } from '../dist/domain/evaluate.js';
import { parseBundle, parseSpec, specDigest } from '../dist/domain/wire.js';
import { readJson } from '../dist/json-file.js';

const manifest = 'specs/faucet.json';
const publicFile = 'fixtures/public/faucet-warmup.json';
const syntheticFile = 'fixtures/synthetic/over-budget.json';
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const spec = parseSpec(read(manifest));
const warmup = parseBundle(read(publicFile));
const overBudget = parseBundle(read(syntheticFile));
const check = (result, id) => result.assertions.find((assertion) => assertion.id === id).verdict;

function mock(bundle = warmup) {
  return { ...structuredClone(bundle), source: 'synthetic', provenance: 'Fabricated test observations.' };
}

test('manifest normalization and strict schema bind the captures', () => {
  const reversed = Object.fromEntries(Object.entries(spec).reverse());
  reversed.cases = reversed.cases.map((scenario) => ({ ...scenario, valueWei: '000', target: scenario.target.toUpperCase() }));
  assert.equal(specDigest(parseSpec(reversed)), warmup.specDigest);
  assert.throws(() => parseSpec({ ...spec, schemaVersion: 2 }), /Invalid manifest.schemaVersion/);
  assert.throws(() => parseSpec({ ...spec, cases: [...spec.cases, ...spec.cases] }), /Invalid/);
  assert.throws(() => parseSpec({ ...spec, roles: { warmup: '0x123' } }), /Invalid/);
  assert.throws(() => parseSpec({ ...spec, comparison: 'funding-path' }), /Invalid/);
  assert.throws(() => parseSpec({ ...spec, rpcUrl: 'secret' }), /Invalid manifest/);
  assert.throws(() => parseBundle({ ...warmup, txHash: 'invalid' }), /Invalid bundle.txHash/);
  assert.throws(() => parseBundle({ ...warmup, receipt: undefined }), /Invalid bundle.receipt/);
  const forged = mock(overBudget);
  forged.specDigest = '0'.repeat(64);
  assert.equal(evaluateCase(spec, forged).exitCode, 2);
});

test('public fixture passes the equal threshold with independent exact measures', () => {
  const result = evaluateCase(spec, warmup);
  assert.equal(result.exitCode, 0);
  assert.equal(result.measures.maxGasBudgetWei, '100000000000000');
  assert.equal(result.measures.quotaDebitWei, '100000000000000');
  assert.equal(result.measures.receiptFeeWei, '58730000000000');
  assert.equal(result.measures.settledFeeWei, '58730000000000');
  const large = mock();
  large.transaction.gasLimit = '9007199254740993';
  assert.equal(evaluateCase(spec, parseBundle(large)).measures.maxGasBudgetWei, '9007199254740993000000000');
});

test('missing dynamic fee caps and a zero-gas receipt cannot support a verdict', () => {
  const absentCap = mock();
  absentCap.transaction.maxFeePerGas = null;
  const absentPriority = mock();
  absentPriority.transaction.maxPriorityFeePerGas = null;
  const zeroGas = mock();
  zeroGas.receipt.gasUsed = '0';
  for (const bundle of [absentCap, absentPriority, zeroGas]) {
    const result = evaluateCase(spec, parseBundle(bundle));
    assert.equal(result.exitCode, 2);
    assert.equal(check(result, 'INCLUSION'), 'INCONCLUSIVE');
  }
});

test('evidence loader accepts bounded UTF-8 JSON files and rejects invalid input', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'trooper-evidence-'));
  context.after(() => rm(directory, { force: true, recursive: true }));
  const path = join(directory, 'evidence.json');
  const input = pathToFileURL(path);
  await writeFile(path, '{"checked":true}');
  assert.deepEqual(await readJson(input, 'fixture'), { checked: true });
  await assert.rejects(readJson(directory, 'fixture'), /regular JSON file/);
  await truncate(path, 4 * 1024 * 1024 + 1);
  await assert.rejects(readJson(input, 'fixture'), /4 MiB limit/);
  await writeFile(path, Buffer.from([0x22, 0xc3, 0x28, 0x22]));
  await assert.rejects(readJson(input, 'fixture'), /regular JSON file/);
});

test('synthetic successful overage fails even without unrelated settlement evidence', () => {
  const pair = compareCases(spec, overBudget, warmup);
  assert.equal(pair.exitCode, 1);
  assert.equal(pair.comparison.verdict, 'PASS');
  assert.equal(check(pair.candidate, 'EXECUTION'), 'PASS');
  assert.equal(check(pair.candidate, 'QUOTA_BUDGET'), 'FAIL');
  const incomplete = mock(overBudget);
  incomplete.state.after.lockedBalanceWei = null;
  const result = evaluateCase(spec, incomplete);
  assert.equal(result.exitCode, 1);
  assert.equal(check(result, 'FEE_SOURCE'), 'INCONCLUSIVE');
});

test('synthetic missing, invalidated, or ambiguous evidence cannot pass or create a quota failure', () => {
  for (const mutate of [
    (bundle) => { bundle.receipt = null; },
    (bundle) => { bundle.transaction.position.index = '1'; },
    (bundle) => { bundle.inclusion.transactions.push('0x' + '1'.repeat(64)); },
    (bundle) => { bundle.state.before.block.hash = bundle.inclusion.hash; },
    (bundle) => { bundle.receipt.payer = bundle.transaction.sender; },
    (bundle) => { bundle.state.after.quotas.warmup.period = '20795'; },
    (bundle) => { bundle.receipt.status = '0'; },
    (bundle) => { bundle.transaction.type = bundle.receipt.type = '0x2'; },
    (bundle) => { bundle.head = { hash: bundle.inclusion.hash, number: bundle.inclusion.number }; },
  ]) {
    const bundle = mock(overBudget);
    mutate(bundle);
    assert.equal(evaluateCase(spec, bundle).exitCode, 2, mutate.toString());
  }
  const incomplete = mock();
  incomplete.state.after.lockedBalanceWei = null;
  assert.equal(evaluateCase(spec, incomplete).exitCode, 2);
});

test('synthetic changes in the call, fee caps, or quota period make the pair incomparable', () => {
  for (const mutate of [
    (bundle) => { bundle.transaction.calldata = '0x11223344'; },
    (bundle) => { bundle.transaction.sender = bundle.receipt.sender = '0x' + 'a'.repeat(40); },
    (bundle) => { bundle.transaction.target = bundle.receipt.target = '0x' + 'a'.repeat(40); },
    (bundle) => { bundle.transaction.maxFeePerGas = '2000000000'; },
    (bundle) => { bundle.state.before.quotas.warmup.period = bundle.state.after.quotas.warmup.period = '20795'; },
  ]) {
    const bundle = mock(overBudget);
    mutate(bundle);
    assert.equal(compareCases(spec, bundle, warmup).exitCode, 2, mutate.toString());
  }
});

test('synthetic protected-role checks only claim isolation at observed anchors', () => {
  const localSpec = structuredClone(spec);
  localSpec.roles.control = '0x' + 'b'.repeat(40);
  localSpec.cases[0].protectedRoles.push('control');
  const bundle = mock();
  bundle.specDigest = specDigest(localSpec);
  for (const snapshot of [bundle.state.before, bundle.state.after]) {
    snapshot.quotas.control = { remainingWei: '1000', period: '20794' };
  }
  assert.equal(check(evaluateCase(localSpec, bundle), 'ISOLATION:control'), 'PASS');
  bundle.state.after.quotas.control.remainingWei = '999';
  assert.equal(check(evaluateCase(localSpec, bundle), 'ISOLATION:control'), 'FAIL');
  bundle.state.after.quotas.control = null;
  assert.equal(check(evaluateCase(localSpec, bundle), 'ISOLATION:control'), 'INCONCLUSIVE');
});

test('CLI emits stable JSON with exit codes 0, 1 and 2', () => {
  for (const [path, code] of [[publicFile, 0], [syntheticFile, 1], ['missing.json', 2]]) {
    const run = spawnSync(process.execPath, ['dist/cli.js', 'gate', '--spec', manifest, '--candidate', path, '--format', 'json'], { encoding: 'utf8' });
    assert.equal(run.status, code, run.stderr);
    const report = JSON.parse(run.stdout);
    assert.equal(report.schemaVersion, 1);
    assert.equal(report.exitCode, code);
    assert.equal(report.evidenceMode, 'offline');
  }
});
