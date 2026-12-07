import { randomUUID } from 'node:crypto';
import { link, open, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { inclusionIssue } from './domain/evaluate.js';
import type { Anchor, Bundle, Hex, Spec } from './domain/types.js';
import { InputError, parseBundle, specDigest } from './domain/wire.js';
import { Atlantic } from './rpc/atlantic.js';
import { RpcError } from './rpc/client.js';

export async function collect(spec: Spec, caseId: string, txHash: Hex, atlantic: Atlantic, claimedHead?: Anchor): Promise<Bundle> {
  const scenario = spec.cases.find((candidate) => candidate.id === caseId);
  if (!scenario) throw new InputError('Case is not in the reviewed manifest.');
  if (scenario.target !== spec.roles[scenario.senderRole] || scenario.valueWei !== '0' || scenario.calldata !== '0x') {
    throw new InputError('Capture supports only the reviewed empty zero-value self-call.');
  }
  await atlantic.verifyChain(spec);
  const [transaction, receipt] = await Promise.all([atlantic.transaction(txHash), atlantic.receipt(txHash)]);
  if (transaction.sender !== spec.roles[scenario.senderRole] || transaction.target !== scenario.target ||
      transaction.calldata !== scenario.calldata || transaction.valueWei !== scenario.valueWei ||
      transaction.type !== '0x53' || transaction.emptyPayerData === false) {
    throw new RpcError('RPC_MISMATCH', 'Transaction does not match the reviewed native self-call profile; no calldata was captured.');
  }
  const [inclusion, latest] = await Promise.all([atlantic.inclusion(transaction.position.block.hash), atlantic.head()]);
  const parent = await atlantic.parent(inclusion.parentHash);
  const head = claimedHead ?? latest;
  if (BigInt(latest.number) < BigInt(head.number) ||
      BigInt(head.number) - BigInt(inclusion.number) + 1n < BigInt(spec.confirmationPolicy.minConfirmations)) {
    throw new RpcError('RPC_UNAVAILABLE', 'Provider head does not meet the requested confirmation depth or evidence head.');
  }
  const bundle: Bundle = {
    schemaVersion: 1, specDigest: specDigest(spec), caseId, chainId: spec.chainId, profileId: spec.profileId,
    capturedAt: new Date().toISOString(), source: 'public-historical', provenance: 'Read-only Atlantic FaucetSponsor profile capture.',
    txHash, transaction, receipt, parent, inclusion, head, state: { before: null, after: null },
  };
  const issue = inclusionIssue(bundle, spec);
  if (issue) throw new RpcError('RPC_MISMATCH', issue);
  await Promise.all([atlantic.checkCanonical(parent), atlantic.checkCanonical(inclusion)]);
  const [before, after] = await Promise.all([atlantic.snapshot(spec, scenario, parent), atlantic.snapshot(spec, scenario, inclusion)]);
  await Promise.all([atlantic.checkCanonical(parent), atlantic.checkCanonical(inclusion)]);
  await atlantic.checkCanonical(head);
  return parseBundle({ ...bundle, state: { before, after } });
}

export async function writeCapture(path: string, bundle: Bundle): Promise<void> {
  const temporary = join(dirname(path), `.trooper-${randomUUID()}.tmp`);
  let created = false;
  try {
    const file = await open(temporary, 'wx', 0o600);
    created = true;
    try {
      await file.writeFile(`${JSON.stringify(bundle, null, 2)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await link(temporary, path);
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST') {
      throw new InputError('Capture destination already exists; choose a new output file.');
    }
    throw new InputError('Cannot write capture; check the output directory and filesystem permissions.');
  } finally {
    if (created) await unlink(temporary).catch(() => undefined);
  }
}
