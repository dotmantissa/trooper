import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { collect } from '../dist/capture.js';
import { evaluateCase } from '../dist/domain/evaluate.js';
import { parseBundle, parseSpec } from '../dist/domain/wire.js';
import { recheckAnchors, recheckBundle } from '../dist/recheck.js';
import { Atlantic } from '../dist/rpc/atlantic.js';
import { RpcClient } from '../dist/rpc/client.js';

const write = promisify(execFile);
const specPath = 'specs/faucet.json';
const fixturePath = 'fixtures/public/faucet-warmup.json';
const spec = parseSpec(JSON.parse(readFileSync(specPath, 'utf8')));
const fixture = parseBundle(JSON.parse(readFileSync(fixturePath, 'utf8')));
const { inclusion, parent, head, state } = fixture;
const MOCK_SECRET = 'sensitive-mock-do-not-print';

function quantity(value) { return `0x${BigInt(value).toString(16)}`; }
function words(...values) { return `0x${values.map((value) => quantity(value).slice(2).padStart(64, '0')).join('')}`; }
function header(block) { return { hash: block.hash, number: quantity(block.number) }; }

function answer(method, params, bundle = fixture) {
  const { transaction: tx, receipt, inclusion, parent, head, state } = bundle;
  const txPosition = { blockHash: inclusion.hash, blockNumber: quantity(inclusion.number), transactionIndex: '0x0' };
  const [parameter, tag] = params;
  if (method === 'eth_chainId') return quantity(spec.chainId);
  if (method === 'eth_getTransactionByHash') return parameter === tx.hash ? {
    ...txPosition, hash: tx.hash, from: tx.sender, to: tx.target, chainId: quantity(tx.chainId), type: tx.type,
    input: tx.calldata, value: quantity(tx.valueWei), nonce: quantity(tx.nonce), gas: quantity(tx.gasLimit),
    payer: tx.payer, payerData: '0x', maxFeePerGas: quantity(tx.maxFeePerGas), maxPriorityFeePerGas: quantity(tx.maxPriorityFeePerGas),
  } : null;
  if (method === 'eth_getTransactionReceipt') return parameter === tx.hash ? {
    ...txPosition, transactionHash: receipt.txHash, from: tx.sender, to: tx.target, type: receipt.type,
    payer: receipt.payer, status: quantity(receipt.status), gasUsed: quantity(receipt.gasUsed),
    effectiveGasPrice: quantity(receipt.effectiveGasPrice),
  } : null;
  if (method === 'eth_getBlockByHash' || method === 'eth_getBlockByNumber') {
    if (parameter === 'latest' || parameter === quantity(head.number)) return header(head);
    if (parameter === parent.hash || parameter === quantity(parent.number)) return header(parent);
    if (parameter === inclusion.hash || parameter === quantity(inclusion.number)) return {
      ...header(inclusion), parentHash: parent.hash, transactions: inclusion.transactions, withdrawals: [], uncles: [],
      requestsHash: '0xe3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    };
    return null;
  }
  const snapshot = tag === quantity(parent.number) || tag?.blockHash === parent.hash ? state.before : state.after;
  if (method === 'eth_getBalance') return quantity(snapshot.balances.warmup);
  if (method === 'eth_getCode') return '0x';
  if (method === 'eth_call' && parameter.data.startsWith('0xbfd2385e')) {
    const { remainingWei, period } = snapshot.quotas.warmup;
    return words(remainingWei, period);
  }
  if (method === 'eth_call' && parameter.data.startsWith('0x59355736')) return words(snapshot.lockedBalanceWei);
  throw new Error(`Unexpected mock request: ${method}`);
}

async function provider(context, respond = () => undefined, { numberOnly = false } = {}) {
  const requests = [];
  const server = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const { method, params, id } = JSON.parse(raw);
    requests.push({ method, params, url: request.url });
    const result = respond({ method, params, requests });
    if (result?.stall) return;
    if (result?.http) {
      if (result.onClose) response.once('close', result.onClose);
      response.writeHead(result.http, result.headers ?? {});
      if (result.headersOnly) response.flushHeaders();
      else response.end(MOCK_SECRET);
      return;
    }
    const forceNumber = numberOnly && typeof params[1] === 'object';
    const fields = forceNumber || result?.error ? { error: { code: result?.error ?? -32602, message: MOCK_SECRET } } :
      { result: result && 'result' in result ? result.result : answer(method, params) };
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ jsonrpc: '2.0', id, ...fields }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const endpoint = `http://127.0.0.1:${server.address().port}/rpc?token=${MOCK_SECRET}`;
  return { endpoint, requests, adapter: new Atlantic(new RpcClient(endpoint)) };
}

test('capture uses checked heights for calls and hash anchors with bounded fallback for balances and code', async (context) => {
  for (const numberOnly of [false, true]) {
    const { adapter, requests } = await provider(context, ({ method, params }) => method === 'eth_call' &&
      typeof params[1] === 'object' ? { result: words('1', '1') } : undefined, { numberOnly });
    const bundle = await collect(spec, fixture.caseId, fixture.txHash, adapter);
    assert.deepEqual(bundle.state, fixture.state);
    assert.equal(evaluateCase(spec, bundle).exitCode, 0);
    await recheckBundle(spec, fixture, adapter);
    assert.ok(requests.every(({ method, params }) => !/send|sign|write/i.test(method) &&
      (method !== 'eth_call' || [spec.contracts.sponsor, spec.contracts.registry].includes(params[0].to))));
    const contractReads = requests.filter(({ method }) => method === 'eth_call');
    assert.ok(contractReads.length && contractReads.every(({ params }) => typeof params[1] === 'string' && params[1] !== 'latest'));
    const stateReads = requests.filter(({ method }) => ['eth_getCode', 'eth_getBalance'].includes(method));
    assert.ok(stateReads.some(({ params }) => params[1]?.requireCanonical === true));
    assert.equal(stateReads.some(({ params }) => typeof params[1] === 'string'), numberOnly);
  }
});

test('wrong chain, absent transaction, conflicting receipt, shallow head and reorg fail closed', async (context) => {
  const cases = [
    [(method) => method === 'eth_chainId' ? { result: '0x1' } : undefined, 'RPC_MISMATCH'],
    [(method) => method === 'eth_getTransactionByHash' ? { result: null } : undefined, 'RPC_UNAVAILABLE'],
    [(method, params) => method === 'eth_getTransactionByHash' ?
      { result: { ...answer(method, params), maxPriorityFeePerGas: null } } : undefined, 'RPC_UNAVAILABLE'],
    [(method, params) => method === 'eth_getTransactionReceipt' ? { result: { ...answer(method, params), transactionIndex: '0x1' } } : undefined, 'RPC_MISMATCH'],
    [(method, params) => method === 'eth_getBlockByNumber' && params[0] === 'latest' ? { result: header(inclusion) } : undefined, 'RPC_UNAVAILABLE'],
    [(method, params, requests) => method === 'eth_getBlockByNumber' && params[0] === quantity(inclusion.number) &&
      requests.filter((request) => request.method === method && request.params[0] === params[0]).length === 2 ?
      { result: header({ ...inclusion, hash: parent.hash }) } : undefined, 'RPC_MISMATCH'],
  ];
  for (const [respond, kind] of cases) {
    const { adapter } = await provider(context, ({ method, params, requests }) => respond(method, params, requests));
    await assert.rejects(collect(spec, fixture.caseId, fixture.txHash, adapter), { kind });
  }
});

test('RPC rejects an inconsistent latest hash at the claimed head height', async (context) => {
  const { adapter } = await provider(context, ({ method, params }) => method === 'eth_getBlockByNumber' && params[0] === 'latest' ?
    { result: header({ ...head, hash: '0x' + '1'.repeat(64) }) } : undefined);
  await assert.rejects(recheckBundle(spec, fixture, adapter), { kind: 'RPC_MISMATCH' });
});

test('the final RPC check rereads each unique anchor and catches a later canonical change', async (context) => {
  let changed = false;
  const { adapter, requests } = await provider(context, ({ method, params }) => changed && method === 'eth_getBlockByNumber' &&
    params[0] === quantity(inclusion.number) ? { result: header({ ...inclusion, hash: '0x' + '1'.repeat(64) }) } : undefined);
  await recheckBundle(spec, fixture, adapter);
  const previousCalls = requests.length;
  await recheckAnchors([fixture, fixture], adapter);
  assert.deepEqual(requests.slice(previousCalls).map(({ method, params }) => [method, params[0]]).sort(),
    [parent, inclusion, head].map(({ number }) => ['eth_getBlockByNumber', quantity(number)]).sort());
  changed = true;
  await assert.rejects(recheckAnchors([fixture], adapter), { kind: 'RPC_MISMATCH' });
});

test('recheck distinguishes altered evidence from unavailable historical reads', async (context) => {
  const { adapter } = await provider(context);
  const tampered = structuredClone(fixture);
  tampered.state.after.quotas.warmup.remainingWei = '1';
  assert.equal(evaluateCase(spec, tampered).exitCode, 1);
  await assert.rejects(recheckBundle(spec, tampered, adapter), { kind: 'RPC_MISMATCH' });
  const missing = await provider(context, ({ method, params }) => method === 'eth_call' && params[0].to === spec.contracts.registry ? { error: -32601 } : undefined);
  const bundle = await collect(spec, fixture.caseId, fixture.txHash, missing.adapter);
  assert.equal(bundle.state.after.lockedBalanceWei, null);
  assert.equal(evaluateCase(spec, bundle).exitCode, 2);
  const partial = await recheckBundle(spec, fixture, missing.adapter);
  assert.deepEqual(partial.missing, ['state.before.lockedBalanceWei', 'state.after.lockedBalanceWei']);
  assert.equal(evaluateCase(spec, partial.bundle).exitCode, 2);
});

test('RPC limits retries, blocks redirects and never dispatches methods outside the allowlist', async (context) => {
  const throttled = await provider(context, ({ requests }) => requests.length === 1 ? { http: 429 } : undefined);
  assert.equal(await new RpcClient(throttled.endpoint).read('eth_chainId'), quantity(spec.chainId));
  assert.equal(throttled.requests.length, 2);

  const redirect = await provider(context, () => ({ http: 307, headers: { Location: '/never' } }));
  const client = new RpcClient(redirect.endpoint);
  await assert.rejects(client.read('eth_chainId'), (error) => error.kind === 'RPC_UNAVAILABLE' && !error.message.includes(MOCK_SECRET));
  await assert.rejects(client.read('eth_sendRawTransaction', ['0x']), { kind: 'RPC_UNAVAILABLE' });
  await assert.rejects(client.read('eth_call', [{ to: spec.contracts.sponsor, data: '0x12345678' }, 'latest']), { kind: 'RPC_UNAVAILABLE' });
  assert.equal(redirect.requests.length, 1);

  const slow = await provider(context, () => ({ stall: true }));
  await assert.rejects(new RpcClient(slow.endpoint, 30).read('eth_chainId'), { kind: 'RPC_UNAVAILABLE' });
  assert.ok(slow.requests.length <= 2);
});

test('RPC cancels a response that declares more bytes than the response limit', { timeout: 3000 }, async (context) => {
  let onClose;
  const closed = new Promise((resolve) => { onClose = resolve; });
  const { endpoint } = await provider(context, () => ({
    http: 200, headers: { 'Content-Length': 4 * 1024 * 1024 + 1 }, headersOnly: true, onClose,
  }));
  await assert.rejects(new RpcClient(endpoint).read('eth_chainId'), { kind: 'RPC_UNAVAILABLE' });
  await closed;
});

test('CLI capture is atomic, refuses overwrites, and rejects altered RPC-checked claims', async (context) => {
  const { endpoint } = await provider(context);
  const folder = await mkdtemp(join(tmpdir(), 'trooper-test-'));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const out = join(folder, 'capture.json');
  const run = (args) => write(process.execPath, ['dist/cli.js', ...args], { env: { ...process.env, TROOPER_RPC_URL: endpoint } });
  const capture = ['capture', '--spec', specPath, '--case', fixture.caseId, '--tx', fixture.txHash, '--out', out];
  await run(capture);
  const data = await readFile(out, 'utf8');
  assert.ok(!data.includes(MOCK_SECRET));
  await assert.rejects(run(capture), (error) => error.code === 2 && /already exists/.test(error.stderr));
  assert.deepEqual(await readdir(folder), ['capture.json']);
  assert.equal(await readFile(out, 'utf8'), data);
  const gate = ['gate', '--spec', specPath, '--candidate', out, '--rpc', '--format', 'json'];
  assert.equal(JSON.parse((await run(gate)).stdout).evidenceMode, 'rpc-checked');
  const changed = JSON.parse(data);
  changed.state.after.quotas.warmup.remainingWei = '0';
  await writeFile(out, JSON.stringify(changed));
  await assert.rejects(run(gate), (error) => {
    const report = JSON.parse(error.stdout);
    assert.equal(error.code, 2);
    assert.equal(report.evidenceMode, 'rpc-unverified');
    assert.equal(report.issues[0].kind, 'RPC_MISMATCH');
    assert.ok(!error.stdout.includes(MOCK_SECRET) && !error.stderr.includes(MOCK_SECRET));
    return true;
  });
});

test('RPC mode preserves a freshly corroborated quota failure when settlement reads are unavailable', async (context) => {
  const overage = '9800000000000000';
  const { endpoint } = await provider(context, ({ method, params }) => {
    if (method !== 'eth_call') return undefined;
    if (params[0].to === spec.contracts.registry) return { error: -32601 };
    return params[1] === quantity(inclusion.number) ? { result: words(overage, state.after.quotas.warmup.period) } : undefined;
  });
  const folder = await mkdtemp(join(tmpdir(), 'trooper-test-'));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, 'mock-provider-capture.json');
  const altered = structuredClone(fixture);
  altered.provenance = 'Predetermined test-only observations from a local mock provider.';
  altered.state.after.quotas.warmup.remainingWei = overage;
  await writeFile(path, JSON.stringify(altered));
  const args = ['dist/cli.js', 'gate', '--spec', specPath, '--candidate', path, '--rpc', '--format', 'json'];
  await assert.rejects(write(process.execPath, args, { env: { ...process.env, TROOPER_RPC_URL: endpoint } }), (error) => {
    const report = JSON.parse(error.stdout);
    assert.equal(error.code, 1);
    assert.equal(report.evidenceMode, 'rpc-unverified');
    assert.equal(report.candidate.assertions.find((check) => check.id === 'FEE_SOURCE').verdict, 'INCONCLUSIVE');
    assert.equal(report.candidate.assertions.find((check) => check.id === 'QUOTA_BUDGET').verdict, 'FAIL');
    return true;
  });
});

test('paired RPC gate rejects a candidate that becomes noncanonical during baseline verification', async (context) => {
  const baseline = structuredClone(fixture);
  baseline.provenance = 'Earlier observation from a local mock provider.';
  baseline.txHash = baseline.transaction.hash = baseline.receipt.txHash = '0x' + '1'.repeat(64);
  baseline.transaction.nonce = '0';
  baseline.transaction.gasLimit = '90000';
  baseline.parent = { hash: '0x' + '2'.repeat(64), number: (BigInt(inclusion.number) - 3n).toString() };
  const baselineBlock = { hash: '0x' + '3'.repeat(64), number: (BigInt(inclusion.number) - 2n).toString() };
  baseline.inclusion = { ...inclusion, ...baselineBlock, parentHash: baseline.parent.hash, transactions: [baseline.txHash] };
  baseline.transaction.position.block = baseline.receipt.position.block = baseline.state.after.block = baselineBlock;
  baseline.state.before.block = baseline.parent;
  const baselineKeys = new Set([baseline.txHash, baselineBlock.hash, baseline.parent.hash,
    quantity(baselineBlock.number), quantity(baseline.parent.number)]);
  let changed = false;
  let checkingBaseline = false;
  const { endpoint } = await provider(context, ({ method, params }) => {
    const [key, tag] = params;
    if (method === 'eth_getTransactionByHash' && key === baseline.txHash) checkingBaseline = true;
    if (changed && checkingBaseline && method === 'eth_getBlockByNumber' && key === quantity(inclusion.number)) {
      return { result: header({ ...inclusion, hash: '0x' + '4'.repeat(64) }) };
    }
    return baselineKeys.has(key) || baselineKeys.has(tag?.blockHash ?? tag) ? { result: answer(method, params, baseline) } : undefined;
  });
  const folder = await mkdtemp(join(tmpdir(), 'trooper-test-'));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, 'baseline.json');
  await writeFile(path, JSON.stringify(baseline));
  const run = () => write(process.execPath, ['dist/cli.js', 'gate', '--spec', specPath, '--candidate', fixturePath,
    '--baseline', path, '--rpc', '--format', 'json'], { env: { ...process.env, TROOPER_RPC_URL: endpoint } });
  const report = JSON.parse((await run()).stdout);
  assert.equal(report.evidenceMode, 'rpc-checked');
  assert.equal(report.comparison.verdict, 'PASS');

  checkingBaseline = false;
  changed = true;
  await assert.rejects(run(), (error) => {
    const report = JSON.parse(error.stdout);
    assert.equal(error.code, 2);
    assert.equal(report.evidenceMode, 'rpc-unverified');
    assert.equal(report.issues[0].kind, 'RPC_MISMATCH');
    return true;
  });
});

test('proof receipt verifier checks supplied A/B/C roles, confirms B is last and leaves attribution unresolved', async (context) => {
  const accountA = '0x' + 'a'.repeat(40);
  const accountC = '0x' + 'c'.repeat(40);
  const fakeBoundary = (digit, sender, offset, type, status) => {
    const bundle = structuredClone(fixture);
    const number = BigInt(inclusion.number) + offset;
    const txHash = '0x' + digit.repeat(64);
    bundle.source = 'synthetic';
    bundle.txHash = bundle.transaction.hash = bundle.receipt.txHash = txHash;
    bundle.transaction.sender = bundle.receipt.sender = sender;
    bundle.transaction.type = bundle.receipt.type = type;
    bundle.receipt.status = status;
    bundle.inclusion = {
      ...bundle.inclusion, hash: '0x' + ('a' + digit).repeat(32), number: number.toString(),
      parentHash: '0x' + ('b' + digit).repeat(32), transactions: [txHash],
    };
    bundle.parent = { hash: bundle.inclusion.parentHash, number: (number - 1n).toString() };
    return bundle;
  };
  const first = fakeBoundary('1', accountA, -6n, '0x53', '0');
  const second = fakeBoundary('2', accountC, -3n, '0x2', '1');
  const later = fakeBoundary('3', accountC, 3n, '0x53', '0');
  const { endpoint, requests } = await provider(context, ({ method, params }) => {
    const [key] = params;
    const bundle = [first, second, later].find((item) => [item.txHash, item.inclusion.hash, item.parent.hash,
      quantity(item.inclusion.number), quantity(item.parent.number)].includes(key));
    return bundle ? { result: answer(method, params, bundle) } : undefined;
  });
  const run = (secondHash, sponsor = spec.contracts.sponsor) => write(process.execPath, ['scripts/verify-proof.mjs',
    '--a-address', accountA, '--b-address', fixture.transaction.sender, '--c-address', accountC, '--sponsor', sponsor,
    '--boundary', first.txHash, '--boundary', secondHash, '--b-control', fixture.txHash, '--confirmations', '2',
  ], { env: { ...process.env, TROOPER_RPC_URL: endpoint } });

  const report = JSON.parse((await run(second.txHash)).stdout);
  assert.equal(report.receiptChecks, 'PASS');
  assert.equal(report.boundaryOutcomes, 'NOT_VERIFIED');
  assert.equal(report.quotaAndSettlement, 'NOT_VERIFIED');
  assert.deepEqual(report.boundaries.map(({ status }) => status), ['0', '1']);
  assert.equal(report.control.txHash, fixture.txHash);
  assert.ok(requests.every(({ method }) => /^(eth_chainId|eth_getBlockBy.*|eth_getTransaction.*)$/.test(method)));
  await assert.rejects(run(later.txHash), (error) => error.code === 2 && /precede/.test(error.stderr));
  await assert.rejects(run(second.txHash, accountA), (error) => error.code === 2 && /designated payer/.test(error.stderr));
  await assert.rejects(run(first.txHash), (error) => error.code === 2 && /must be distinct/.test(error.stderr));
});
