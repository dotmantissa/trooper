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
import { recheckBundle } from '../dist/recheck.js';
import { Atlantic } from '../dist/rpc/atlantic.js';
import { RpcClient } from '../dist/rpc/client.js';

const write = promisify(execFile);
const specPath = 'specs/faucet.json';
const fixturePath = 'fixtures/public/faucet-warmup.json';
const spec = parseSpec(JSON.parse(readFileSync(specPath, 'utf8')));
const fixture = parseBundle(JSON.parse(readFileSync(fixturePath, 'utf8')));
const { transaction: tx, receipt, inclusion, parent, head, state } = fixture;
const txPosition = { blockHash: inclusion.hash, blockNumber: quantity(inclusion.number), transactionIndex: '0x0' };
const MOCK_SECRET = 'sensitive-mock-do-not-print';

function quantity(value) { return `0x${BigInt(value).toString(16)}`; }
function words(...values) { return `0x${values.map((value) => quantity(value).slice(2).padStart(64, '0')).join('')}`; }
function header(block) { return { hash: block.hash, number: quantity(block.number) }; }

function answer(method, params) {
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
      response.writeHead(result.http, result.headers ?? {});
      response.end(MOCK_SECRET);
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
