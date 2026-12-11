import { parseArgs } from 'node:util';
import { address, hash, InputError } from '../dist/domain/wire.js';
import { recheckAnchors } from '../dist/recheck.js';
import { Atlantic } from '../dist/rpc/atlantic.js';
import { RpcClient, RpcError } from '../dist/rpc/client.js';

const USAGE = `Usage: node scripts/verify-proof.mjs --a-address ADDRESS --b-address ADDRESS --c-address ADDRESS \
--sponsor ADDRESS --boundary HASH --boundary HASH --b-control HASH --confirmations COUNT
Checks confirmed receipts against the supplied A/B/C roles and the order of the Account B control. Does not establish quota or fee attribution.`;

function options(args) {
  let parsed;
  try {
    parsed = parseArgs({ args, tokens: true, options: {
      'a-address': { type: 'string' }, 'b-address': { type: 'string' }, 'c-address': { type: 'string' },
      sponsor: { type: 'string' }, boundary: { type: 'string', multiple: true },
      'b-control': { type: 'string' }, confirmations: { type: 'string' },
    } });
  } catch {
    throw new InputError(USAGE);
  }
  const { values, tokens } = parsed;
  const names = tokens.filter(({ kind, name }) => kind === 'option' && name !== 'boundary').map(({ name }) => name);
  const depth = Number(values.confirmations);
  if (new Set(names).size !== names.length || values.boundary?.length !== 2 ||
      !/^[1-9][0-9]*$/.test(values.confirmations ?? '') || !Number.isSafeInteger(depth)) throw new InputError(USAGE);
  const accounts = Object.fromEntries(['a', 'b', 'c'].map((role) => [role, address(values[`${role}-address`], `Account ${role.toUpperCase()} address`)]));
  const sponsor = address(values.sponsor, 'sponsor address');
  const boundaries = values.boundary.map((value) => hash(value, 'boundary transaction hash'));
  const control = hash(values['b-control'], 'Account B control transaction hash');
  if (new Set(Object.values(accounts)).size !== 3 || new Set([...boundaries, control]).size !== 3) {
    throw new InputError('Account addresses must be distinct, and the two boundary hashes and control hash must be distinct.');
  }
  return { accounts, sponsor, boundaries, control, depth };
}

function precedes(earlier, later) {
  return BigInt(earlier.block.number) < BigInt(later.block.number) ||
    (earlier.block.number === later.block.number && earlier.block.hash === later.block.hash && BigInt(earlier.index) < BigInt(later.index));
}

function observation({ transaction, receipt, parent, head }) {
  return {
    txHash: transaction.hash, sender: transaction.sender, type: transaction.type, status: receipt.status,
    parent, position: receipt.position, checkedHead: head,
    envelopePayer: transaction.payer, receiptPayer: receipt.payer,
    receiptFeeWei: (BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice)).toString(),
  };
}

const args = process.argv.slice(2);
if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
  console.log(USAGE);
} else {
  try {
    const { accounts, sponsor, boundaries, control, depth } = options(args);
    const connect = () => new Atlantic(new RpcClient(process.env.TROOPER_RPC_URL));
    const confirm = async (txHash) => {
      const atlantic = connect();
      await atlantic.verifyChain();
      return atlantic.confirmed(txHash, depth);
    };
    const boundaryReceipts = [];
    for (const txHash of boundaries) boundaryReceipts.push(await confirm(txHash));
    const controlReceipt = await confirm(control);
    for (const boundary of boundaryReceipts) {
      if (![accounts.a, accounts.c].includes(boundary.transaction.sender) ||
          !precedes(boundary.receipt.position, controlReceipt.receipt.position)) {
        throw new InputError('Each boundary must come from the supplied A or C address and precede the Account B control.');
      }
    }
    if (controlReceipt.transaction.sender !== accounts.b || controlReceipt.transaction.type !== '0x53' ||
        controlReceipt.receipt.status !== '1' || controlReceipt.transaction.payer !== sponsor || controlReceipt.receipt.payer !== sponsor) {
      throw new InputError('The control must be a successful Account B native receipt with the designated payer in the transaction and receipt.');
    }
    await recheckAnchors([...boundaryReceipts, controlReceipt], connect());
    console.log(JSON.stringify({
      schemaVersion: 1, receiptChecks: 'PASS', boundaryOutcomes: 'NOT_VERIFIED', quotaAndSettlement: 'NOT_VERIFIED',
      boundaries: boundaryReceipts.map(observation), control: observation(controlReceipt),
    }, null, 2));
  } catch (error) {
    console.error(error instanceof RpcError ? `${error.kind}: ${error.message}` :
      error instanceof InputError ? error.message : 'Unable to verify proof receipts.');
    process.exitCode = 2;
  }
}
