#!/usr/bin/env node
import { open } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { compareCases } from './domain/compare.js';
import { InputError, parseBundle, parseSpec } from './domain/wire.js';
import { incomplete, render } from './report.js';

const USAGE = 'Usage: trooper gate --spec FILE --candidate FILE [--baseline FILE] [--format human|json]';

async function readJson(path: string, label: string): Promise<unknown> {
  const limit = 4 * 1024 * 1024;
  try {
    const handle = await open(path, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > limit) throw new Error();
      const buffer = Buffer.alloc(limit + 1);
      const { bytesRead } = await handle.read({ buffer, length: limit + 1, position: 0 });
      if (bytesRead > limit) throw new Error();
      return JSON.parse(buffer.toString('utf8', 0, bytesRead)) as unknown;
    } finally {
      await handle.close();
    }
  } catch {
    throw new InputError(`Cannot read ${label} as a JSON file (4 MiB limit).`);
  }
}

async function main(args: string[]): Promise<number> {
  const [command, ...options] = args;
  if (command === '--help' || command === '-h' || (command === 'gate' && options.length === 1 && options[0] === '--help')) {
    console.log(USAGE);
    return 0;
  }
  let format: 'human' | 'json' = options.some((option, index) => option === '--format=json' ||
    (option === '--format' && options[index + 1] === 'json')) ? 'json' : 'human';
  try {
    if (command !== 'gate') throw new InputError(USAGE);
    let values;
    try {
      const parsed = parseArgs({ args: options, tokens: true, options: {
        spec: { type: 'string' }, candidate: { type: 'string' }, baseline: { type: 'string' }, format: { type: 'string' },
      } });
      const names = parsed.tokens.flatMap((token) => token.kind === 'option' ? [token.name] : []);
      if (names.length !== new Set(names).size) throw new Error();
      values = parsed.values;
    } catch {
      throw new InputError(USAGE);
    }
    if (!values.spec || !values.candidate || values.baseline === '' ||
      (values.format !== undefined && values.format !== 'human' && values.format !== 'json')) throw new InputError(USAGE);
    format = values.format ?? 'human';
    const spec = parseSpec(await readJson(values.spec, 'manifest'));
    const candidate = parseBundle(await readJson(values.candidate, 'candidate'));
    const baseline = values.baseline ? parseBundle(await readJson(values.baseline, 'baseline')) : null;
    const report = compareCases(spec, candidate, baseline);
    console.log(render(report, format));
    return report.exitCode;
  } catch (error) {
    const reason = error instanceof InputError ? error.message : 'Unable to complete the command.';
    console.error(reason);
    if (format === 'json') console.log(render(incomplete('INPUT', reason), format));
    return 2;
  }
}

process.exitCode = await main(process.argv.slice(2));
