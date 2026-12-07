#!/usr/bin/env node
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { collect, writeCapture } from './capture.js';
import { compareCases } from './domain/compare.js';
import { verdict } from './domain/evaluate.js';
import { hash, InputError, parseBundle, parseSpec } from './domain/wire.js';
import { recheckBundle } from './recheck.js';
import { incomplete, render } from './report.js';
import { Atlantic } from './rpc/atlantic.js';
import { RpcClient, RpcError } from './rpc/client.js';

const USAGE = `Usage:
  trooper capture --spec FILE --case ID --tx HASH --out FILE
  trooper gate --spec FILE --candidate FILE [--baseline FILE] [--rpc] [--format human|json]`;
const GATE_OPTIONS = {
  spec: { type: 'string' }, candidate: { type: 'string' }, baseline: { type: 'string' },
  format: { type: 'string' }, rpc: { type: 'boolean' },
} as const;
const CAPTURE_OPTIONS = {
  spec: { type: 'string' }, case: { type: 'string' }, tx: { type: 'string' }, out: { type: 'string' },
} as const;

function parseOptions<Options extends typeof GATE_OPTIONS | typeof CAPTURE_OPTIONS>(args: string[], options: Options) {
  try {
    const parsed = parseArgs({ args, tokens: true, options });
    const names = parsed.tokens.flatMap((token) => token.kind === 'option' ? [token.name] : []);
    if (names.length !== new Set(names).size) throw new Error();
    return parsed.values;
  } catch {
    throw new InputError(USAGE);
  }
}

async function readJson(path: string, label: string): Promise<unknown> {
  const limit = 4 * 1024 * 1024;
  try {
    const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > limit) throw new Error();
      const buffer = Buffer.alloc(limit + 1);
      let length = 0;
      while (length <= limit) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(buffer.subarray(0, length))) as unknown;
        length += bytesRead;
      }
      throw new Error();
    } finally {
      await handle.close();
    }
  } catch {
    throw new InputError(`Cannot read ${label} as a JSON file (4 MiB limit).`);
  }
}

async function main(args: string[]): Promise<number> {
  const [command, ...options] = args;
  if (command === '--help' || command === '-h' ||
      ((command === 'gate' || command === 'capture') && options.length === 1 && options[0] === '--help')) {
    console.log(USAGE);
    return 0;
  }
  let format: 'human' | 'json' = options.some((option, index) => option === '--format=json' ||
    (option === '--format' && options[index + 1] === 'json')) ? 'json' : 'human';
  const requestedRpc = options.includes('--rpc');
  let caseId: string | null = null;
  try {
    if (command === 'capture') {
      const values = parseOptions(options, CAPTURE_OPTIONS);
      if (!values.spec || !values.case || !values.tx || !values.out) throw new InputError(USAGE);
      const spec = parseSpec(await readJson(values.spec, 'manifest'));
      const txHash = hash(values.tx, 'transaction hash');
      const atlantic = new Atlantic(new RpcClient(process.env.TROOPER_RPC_URL));
      const bundle = await collect(spec, values.case, txHash, atlantic);
      await writeCapture(values.out, bundle);
      console.log(`Captured ${txHash} for ${bundle.caseId}. Run gate to evaluate the evidence.`);
      return 0;
    }
    if (command !== 'gate') throw new InputError(USAGE);
    const values = parseOptions(options, GATE_OPTIONS);
    if (!values.spec || !values.candidate || values.baseline === '' ||
      (values.format !== undefined && values.format !== 'human' && values.format !== 'json')) throw new InputError(USAGE);
    format = values.format ?? 'human';
    const spec = parseSpec(await readJson(values.spec, 'manifest'));
    let candidate = parseBundle(await readJson(values.candidate, 'candidate'));
    caseId = candidate.caseId;
    let baseline = values.baseline ? parseBundle(await readJson(values.baseline, 'baseline')) : null;
    const missing: string[] = [];
    if (values.rpc) {
      const atlantic = new Atlantic(new RpcClient(process.env.TROOPER_RPC_URL));
      const checked = await recheckBundle(spec, candidate, atlantic);
      candidate = checked.bundle;
      missing.push(...checked.missing.map((field) => `candidate.${field}`));
      if (baseline) {
        const checkedBaseline = await recheckBundle(spec, baseline, atlantic);
        baseline = checkedBaseline.bundle;
        missing.push(...checkedBaseline.missing.map((field) => `baseline.${field}`));
      }
    }
    const mode = !values.rpc ? 'offline' : missing.length ? 'rpc-unverified' : 'rpc-checked';
    const report = compareCases(spec, candidate, baseline, mode);
    if (missing.length) {
      report.exitCode = report.exitCode === 1 ? 1 : 2;
      report.verdict = verdict(report.exitCode);
      report.issues = missing.map((field) => ({ kind: 'RPC_UNAVAILABLE', reason: `Provider could not reproduce ${field}.` }));
    }
    console.log(render(report, format));
    return report.exitCode;
  } catch (error) {
    const reason = error instanceof InputError || error instanceof RpcError ? error.message : 'Unable to complete the command.';
    console.error(reason);
    if (command === 'gate' && (format === 'json' || error instanceof RpcError)) {
      const report = incomplete(error instanceof RpcError ? error.kind : 'INPUT', reason, requestedRpc ? 'rpc-unverified' : 'offline');
      console.log(render({ ...report, caseId }, format));
    }
    return 2;
  }
}

process.exitCode = await main(process.argv.slice(2));
