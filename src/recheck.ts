import { collect } from './capture.js';
import { inclusionIssue } from './domain/evaluate.js';
import type { Bundle, Spec } from './domain/types.js';
import { canonicalJson, parseBundle, specDigest } from './domain/wire.js';
import type { Atlantic } from './rpc/atlantic.js';
import { RpcError } from './rpc/client.js';

function corroborate(claimed: unknown, observed: unknown, label: string, missing: string[]): unknown {
  if (claimed === null || claimed === observed) return claimed;
  if (observed == null) {
    missing.push(label);
    return null;
  }
  if (typeof claimed === 'object' && typeof observed === 'object' && !Array.isArray(claimed) && !Array.isArray(observed)) {
    return Object.fromEntries(Object.entries(claimed).map(([key, value]) => [key,
      corroborate(value, (observed as Record<string, unknown>)[key], `${label}.${key}`, missing)]));
  }
  if (Array.isArray(claimed) && Array.isArray(observed) && canonicalJson(claimed) === canonicalJson(observed)) return claimed;
  throw new RpcError('RPC_MISMATCH', `Fresh provider evidence disagrees with ${label}.`);
}

export async function recheckBundle(spec: Spec, bundle: Bundle, atlantic: Atlantic): Promise<{ bundle: Bundle; missing: string[] }> {
  if (bundle.source === 'synthetic') throw new RpcError('RPC_UNAVAILABLE', 'Synthetic evidence cannot be independently verified.');
  if (bundle.specDigest !== specDigest(spec) || !spec.cases.some((scenario) => scenario.id === bundle.caseId)) {
    throw new RpcError('RPC_MISMATCH', 'Bundle does not bind to the reviewed manifest.');
  }
  const issue = inclusionIssue(bundle, spec);
  if (issue || !bundle.head) throw new RpcError('RPC_MISMATCH', issue ?? 'Missing evidence head.');
  const rebuilt = await collect(spec, bundle.caseId, bundle.txHash, atlantic, bundle.head);
  const corroborated = { ...bundle };
  const missing: string[] = [];
  for (const key of ['transaction', 'receipt', 'parent', 'inclusion', 'head', 'state'] as const) {
    Object.assign(corroborated, { [key]: corroborate(bundle[key], rebuilt[key], key, missing) });
  }
  return { bundle: parseBundle(corroborated), missing };
}
