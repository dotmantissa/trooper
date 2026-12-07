import { inclusionIssue, sameAnchor } from '../domain/evaluate.js';
import { CHAIN_ID, PROFILE, type Address, type Anchor, type Decimal, type Hex, type Inclusion, type Quota,
  type Receipt, type Scenario, type Snapshot, type Spec, type Transaction } from '../domain/types.js';
import { RpcClient, RpcError } from './client.js';

const EMPTY_REQUESTS_HASH = '0xe3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
type BlockTag = Hex | { blockHash: Hex; requireCanonical: true };
type StateMethod = 'eth_getBalance' | 'eth_getCode' | 'eth_call';

function bad(label: string): never {
  throw new RpcError('RPC_UNAVAILABLE', `Provider did not return usable ${label} evidence.`);
}

function object(input: unknown, label: string): Record<string, unknown> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) bad(label);
  return input as Record<string, unknown>;
}

function hex(input: unknown, pattern: RegExp, label: string): Hex {
  if (typeof input !== 'string' || !pattern.test(input)) bad(label);
  return input.toLowerCase() as Hex;
}

function quantity(input: unknown, label: string): Decimal {
  return BigInt(hex(input, /^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/i, label)).toString() as Decimal;
}

function hash(input: unknown, label: string): Hex {
  return hex(input, /^0x[\da-f]{64}$/i, label);
}

function address(input: unknown, label: string): Address {
  return hex(input, /^0x[\da-f]{40}$/i, label);
}

function anchor(input: unknown, label: string): Anchor {
  const fields = object(input, label);
  return { hash: hash(fields.hash, label), number: quantity(fields.number, label) };
}

function height(block: Anchor): Hex {
  return `0x${BigInt(block.number).toString(16)}`;
}

function contractRead(raw: unknown, words: number, label: string): Decimal[] {
  const data = hex(raw, new RegExp(`^0x[0-9a-f]{${64 * words}}$`, 'i'), label);
  return Array.from({ length: words }, (_, index) => BigInt(`0x${data.slice(2 + 64 * index, 66 + 64 * index)}`).toString() as Decimal);
}

export class Atlantic {
  readonly #numberOnly = new Set<StateMethod>(['eth_call']);
  readonly #stateCache = new Map<string, unknown>();

  constructor(private readonly rpc: RpcClient) {}

  async verifyChain(): Promise<void> {
    if (quantity(await this.rpc.read('eth_chainId'), 'chain ID') !== String(CHAIN_ID)) {
      throw new RpcError('RPC_MISMATCH', 'Endpoint chain ID is not Pharos Atlantic (688689).');
    }
  }

  async transaction(txHash: Hex): Promise<Transaction> {
    const label = 'confirmed transaction';
    const tx = object(await this.rpc.read('eth_getTransactionByHash', [txHash]), label);
    const chainId = Number(quantity(tx.chainId, label));
    if (!Number.isSafeInteger(chainId)) bad(label);
    const calldata = hex(tx.input, /^0x(?:[\da-f]{2})*$/i, label);
    return {
      hash: hash(tx.hash, label), chainId, sender: address(tx.from, label),
      position: {
        block: { hash: hash(tx.blockHash, label), number: quantity(tx.blockNumber, label) },
        index: quantity(tx.transactionIndex, label),
      },
      type: hex(tx.type, /^0x(?:0|[1-9a-f][\da-f]?)$/i, label),
      target: tx.to === null ? null : address(tx.to, label), calldata,
      valueWei: quantity(tx.value, label), nonce: quantity(tx.nonce, label), gasLimit: quantity(tx.gas, label),
      payer: tx.payer == null ? null : address(tx.payer, label),
      emptyPayerData: tx.payerData == null ? null : hex(tx.payerData, /^0x(?:[\da-f]{2})*$/i, label) === '0x',
      maxFeePerGas: tx.maxFeePerGas == null ? null : quantity(tx.maxFeePerGas, label),
      maxPriorityFeePerGas: tx.maxPriorityFeePerGas == null ? null : quantity(tx.maxPriorityFeePerGas, label),
    };
  }

  async receipt(txHash: Hex): Promise<Receipt> {
    const label = 'confirmed receipt';
    const receipt = object(await this.rpc.read('eth_getTransactionReceipt', [txHash]), label);
    const status = quantity(receipt.status, label);
    if (status !== '0' && status !== '1') bad(label);
    return {
      txHash: hash(receipt.transactionHash, label),
      position: {
        block: { hash: hash(receipt.blockHash, label), number: quantity(receipt.blockNumber, label) },
        index: quantity(receipt.transactionIndex, label),
      },
      type: hex(receipt.type, /^0x(?:0|[1-9a-f][\da-f]?)$/i, label), sender: address(receipt.from, label),
      target: receipt.to === null ? null : address(receipt.to, label), status,
      payer: receipt.payer == null ? null : address(receipt.payer, label), gasUsed: quantity(receipt.gasUsed, label),
      effectiveGasPrice: quantity(receipt.effectiveGasPrice, label),
    };
  }

  async inclusion(blockHash: Hex): Promise<Inclusion> {
    const label = 'inclusion block';
    const raw = object(await this.rpc.read('eth_getBlockByHash', [blockHash, false]), label);
    if (!Array.isArray(raw.transactions) || raw.transactions.length > 32768) bad(label);
    const observable = Array.isArray(raw.withdrawals) && Array.isArray(raw.uncles) && typeof raw.requestsHash === 'string';
    const noSystemTransfers = observable ? (raw.withdrawals as unknown[]).length === 0 &&
      (raw.uncles as unknown[]).length === 0 && hash(raw.requestsHash, label) === EMPTY_REQUESTS_HASH : null;
    return { ...anchor(raw, label), parentHash: hash(raw.parentHash, label), noSystemTransfers,
      transactions: raw.transactions.map((item) => hash(item, label)) };
  }

  async parent(blockHash: Hex): Promise<Anchor> {
    return anchor(await this.rpc.read('eth_getBlockByHash', [blockHash, false]), 'parent block');
  }

  async head(): Promise<Anchor> {
    return anchor(await this.rpc.read('eth_getBlockByNumber', ['latest', false]), 'latest block');
  }

  async checkCanonical(block: Anchor): Promise<void> {
    const canonical = anchor(await this.rpc.read('eth_getBlockByNumber', [height(block), false]), 'canonical block');
    if (!sameAnchor(canonical, block)) throw new RpcError('RPC_MISMATCH', 'Provider reports a different canonical block at an evidence height.');
  }

  async confirmed(txHash: Hex, minConfirmations: number, claimedHead?: Anchor) {
    const [transaction, receipt] = await Promise.all([this.transaction(txHash), this.receipt(txHash)]);
    const [inclusion, latest] = await Promise.all([this.inclusion(transaction.position.block.hash), this.head()]);
    const parent = await this.parent(inclusion.parentHash);
    const head = claimedHead ?? latest;
    if (BigInt(latest.number) < BigInt(head.number) ||
        BigInt(head.number) - BigInt(inclusion.number) + 1n < BigInt(minConfirmations)) {
      throw new RpcError('RPC_UNAVAILABLE', 'Provider head does not meet the requested confirmation depth or evidence head.');
    }
    const evidence = { txHash, transaction, receipt, inclusion, parent, head };
    const issue = inclusionIssue({ ...evidence, state: { before: null, after: null } }, {
      chainId: CHAIN_ID, confirmationPolicy: { minConfirmations },
    });
    if (issue) throw new RpcError('RPC_MISMATCH', issue);
    await Promise.all([this.checkCanonical(parent), this.checkCanonical(inclusion)]);
    await this.checkCanonical(head);
    return evidence;
  }

  async #stateRead<Value>(method: StateMethod, params: unknown[], block: Anchor, decode: (raw: unknown) => Value): Promise<Value | null> {
    const key = JSON.stringify([method, block.hash, params]);
    const query = async (tag: BlockTag): Promise<Value> => {
      if (this.#stateCache.has(key)) return decode(this.#stateCache.get(key));
      const raw = await this.rpc.read(method, [...params, tag]);
      const parsed = decode(raw);
      this.#stateCache.set(key, raw);
      return parsed;
    };
    try {
      if (!this.#numberOnly.has(method)) {
        try {
          return await query({ blockHash: block.hash, requireCanonical: true });
        } catch (error) {
          if (!(error instanceof RpcError) || error.providerCode !== -32602) throw error;
          this.#numberOnly.add(method);
        }
      }
      return await query(height(block));
    } catch (error) {
      if (error instanceof RpcError && error.kind === 'RPC_UNAVAILABLE') return null;
      throw error;
    }
  }

  async snapshot(spec: Spec, scenario: Scenario, block: Anchor): Promise<Snapshot> {
    const balances: Snapshot['balances'] = {};
    const quotas: Snapshot['quotas'] = {};
    const sender = spec.roles[scenario.senderRole]!;
    for (const role of [scenario.senderRole, ...scenario.protectedRoles]) {
      const account = spec.roles[role]!;
      balances[role] = await this.#stateRead('eth_getBalance', [account], block, (raw) => quantity(raw, 'ordinary balance'));
      quotas[role] = await this.#stateRead('eth_call', [{ to: PROFILE.sponsor, data: PROFILE.allowance + account.slice(2).padStart(64, '0') }],
        block, (raw): Quota => {
          const [remainingWei, period] = contractRead(raw, 2, 'allowanceOf(address)');
          return { remainingWei: remainingWei!, period: period! };
        });
    }
    const lockedBalanceWei = await this.#stateRead('eth_call', [{ to: PROFILE.registry, data: PROFILE.lockedBalance + PROFILE.sponsor.slice(2).padStart(64, '0') }],
      block, (raw) => contractRead(raw, 1, 'lockedBalanceOf(address)')[0]!);
    const senderCodeEmpty = await this.#stateRead('eth_getCode', [sender], block,
      (raw) => hex(raw, /^0x(?:[\da-f]{2})*$/i, 'account code') === '0x');
    return { block: { hash: block.hash, number: block.number }, balances, quotas, lockedBalanceWei, senderCodeEmpty };
  }
}
