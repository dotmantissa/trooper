import { randomUUID } from 'node:crypto';
import { link, open, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { matchesIntent, supportedScenario, supportedType } from './domain/profile.js';
import { CHALLENGE_PROFILE, type Anchor, type Bundle, type Hex, type Spec } from './domain/types.js';
import { InputError, parseBundle, specDigest } from './domain/wire.js';
import { Atlantic } from './rpc/atlantic.js';
import { RpcError } from './rpc/client.js';

export async function collect(spec: Spec, caseId: string, txHash: Hex, atlantic: Atlantic, claimedHead?: Anchor): Promise<Bundle> {
  const scenario = spec.cases.find((candidate) => candidate.id === caseId);
  if (!scenario) throw new InputError('Case is not in the reviewed manifest.');
  if (!supportedScenario(spec, scenario)) throw new InputError('The case is outside the supported call profile.');
  await atlantic.verifyChain();
  const evidence = await atlantic.confirmed(txHash, spec.confirmationPolicy.minConfirmations, claimedHead, spec.profileId);
  const { transaction, inclusion, parent, head } = evidence;
  if (!matchesIntent(spec, scenario, transaction) || !supportedType(spec, scenario, transaction)) {
    throw new RpcError('RPC_MISMATCH', 'Transaction does not match the reviewed call and profile; no calldata was captured.');
  }
  const [before, after] = await Promise.all([atlantic.snapshot(spec, scenario, parent), atlantic.snapshot(spec, scenario, inclusion)]);
  await Promise.all([atlantic.checkCanonical(parent), atlantic.checkCanonical(inclusion)]);
  await atlantic.checkCanonical(head);
  const challenge = spec.profileId === CHALLENGE_PROFILE.id;
  return parseBundle({
    ...evidence, schemaVersion: 1, specDigest: specDigest(spec), caseId, chainId: spec.chainId, profileId: spec.profileId,
    capturedAt: new Date().toISOString(), source: challenge ? 'challenge-live' : 'public-historical',
    provenance: challenge ? 'Read-only Atlantic ChallengeSponsor profile capture.' : 'Read-only Atlantic FaucetSponsor profile capture.',
    state: { before, after },
  });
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
