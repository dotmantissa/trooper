import { compatibleAnchors } from '../dist/domain/anchors.js';
import { compareCases } from '../dist/domain/compare.js';
import { evaluateCase } from '../dist/domain/evaluate.js';
import { InputError, parseBundle, parseSpec } from '../dist/domain/wire.js';
import { readJson } from '../dist/json-file.js';
import { recheckAnchors, recheckBundle } from '../dist/recheck.js';
import { Atlantic } from '../dist/rpc/atlantic.js';
import { RpcClient, RpcError } from '../dist/rpc/client.js';

const exercises = ['c-budget-decline', 'a-call-decline', 'b-control', 'a-app-revert', 'a-ordinary-call'];
const usage = 'Usage: npm run verify:submission [-- --rpc]';

function read(path) {
  return readJson(new URL(`../${path}`, import.meta.url), path);
}

async function verify(useRpc) {
  const spec = parseSpec(await read('specs/release.json'));
  const bundles = [];
  const hashes = new Set();
  let previousBlock = 0n;
  const mode = useRpc ? 'rpc-checked' : 'offline';
  const connect = () => new Atlantic(new RpcClient(process.env.TROOPER_RPC_URL));

  async function load(id, caseId = id) {
    const bundle = parseBundle(await read(`proof/${id}.json`));
    if (!bundle.inclusion || bundle.caseId !== caseId || bundle.source !== 'challenge-live' || hashes.has(bundle.txHash) ||
        BigInt(bundle.inclusion.number) <= previousBlock) {
      throw new InputError(`${id}: expected a distinct live capture in submission order for ${caseId}.`);
    }
    hashes.add(bundle.txHash);
    previousBlock = BigInt(bundle.inclusion.number);
    bundles.push(bundle);
    if (!compatibleAnchors(bundles)) throw new InputError(`${id}: block anchors conflict with other evidence.`);
    if (!useRpc) return bundle;
    const checked = await recheckBundle(spec, bundle, connect());
    if (checked.missing.length) throw new InputError(`${id}: RPC could not corroborate ${checked.missing.join(', ')}.`);
    return checked.bundle;
  }

  function line(id, bundle, evaluation) {
    const { execution, actualFeeSource, quotaDebitWei, settledFeeWei } = evaluation.measures;
    console.log(`${id}: ${evaluation.verdict} at ${bundle.inclusion.number} · ${execution} · ` +
      `quota ${quotaDebitWei} wei · fee ${settledFeeWei} wei (${actualFeeSource})`);
  }

  for (const id of exercises) {
    const bundle = await load(id);
    const result = evaluateCase(spec, bundle);
    if (result.exitCode !== 0) throw new InputError(`${id}: expected all exercise assertions to pass.`);
    line(id, bundle, result);
  }
  const baseline = await load('baseline', 'quota-budget');
  const candidate = await load('candidate', 'quota-budget');
  const pair = compareCases(spec, candidate, baseline, mode);
  const nonPassing = pair.candidate.assertions.filter(({ verdict }) => verdict !== 'PASS');
  if (pair.exitCode !== 1 || pair.comparison.verdict !== 'PASS' || pair.baseline.exitCode !== 0 ||
      nonPassing.length !== 1 || nonPassing[0].id !== 'QUOTA_BUDGET' || nonPassing[0].verdict !== 'FAIL') {
    throw new InputError('Expected a passing comparable baseline and a candidate that fails only QUOTA_BUDGET.');
  }
  if (useRpc) await recheckAnchors(bundles, connect());
  line('baseline', baseline, pair.baseline);
  line('candidate', candidate, pair.candidate);
  const [budget] = nonPassing;
  console.log(`COMPARABILITY: PASS · QUOTA_BUDGET: FAIL (${budget.observed} > ${budget.expected} wei, expected)`);
  console.log(`Submission evidence: PASS (${mode})`);
}

const args = process.argv.slice(2);
try {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) console.log(usage);
  else if (!args.length || (args.length === 1 && args[0] === '--rpc')) await verify(args.length === 1);
  else throw new InputError(usage);
} catch (error) {
  console.error(error instanceof RpcError ? `${error.kind}: ${error.message}` :
    error instanceof InputError ? error.message : 'Unable to verify submission evidence.');
  process.exitCode = 2;
}
