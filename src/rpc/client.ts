import { setTimeout as delay } from 'node:timers/promises';
import { CHALLENGE_PROFILE, PROFILE } from '../domain/types.js';

const METHODS = [
  'eth_chainId', 'eth_getTransactionByHash', 'eth_getTransactionReceipt', 'eth_getBlockByHash',
  'eth_getBlockByNumber', 'eth_getBalance', 'eth_getCode', 'eth_call',
] as const;
type Method = typeof METHODS[number];
type Failure = 'RPC_UNAVAILABLE' | 'RPC_MISMATCH';

export class RpcError extends Error {
  constructor(readonly kind: Failure, message: string, readonly providerCode?: number) {
    super(message);
  }
}

function safeCall(params: unknown[]): boolean {
  const [call, block] = params;
  if (params.length !== 2 || typeof call !== 'object' || call === null || Object.keys(call).length !== 2 ||
      !('to' in call) || !('data' in call) || typeof call.data !== 'string' ||
      typeof block !== 'string' || !/^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/.test(block)) return false;
  const { data, to } = call;
  if (to === PROFILE.registry) {
    return [PROFILE.sponsor, CHALLENGE_PROFILE.sponsor].some((sponsor) =>
      data === PROFILE.lockedBalance + sponsor.slice(2).padStart(64, '0'));
  }
  const selectors = to === PROFILE.sponsor ? [PROFILE.allowance] :
    to === CHALLENGE_PROFILE.sponsor ? [CHALLENGE_PROFILE.remainingBudget, CHALLENGE_PROFILE.granted] : [];
  return selectors.some((selector) => new RegExp(`^${selector}0{24}[0-9a-f]{40}$`).test(data));
}

async function readResponse(response: Response): Promise<unknown> {
  const limit = 4 * 1024 * 1024;
  const size = response.headers.get('content-length');
  if (!response.body) throw new Error();
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf8', { fatal: true });
  let result = '';
  let bytes = 0;
  try {
    if (size !== null && Number(size) > limit) throw new Error();
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > limit) throw new Error();
      result += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(result + decoder.decode()) as unknown;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export class RpcClient {
  readonly #url: URL;
  readonly #budget = AbortSignal.timeout(60_000);
  readonly #requestTimeout: number;
  #id = 0;

  constructor(endpoint: string | undefined, requestTimeout = 8_000) {
    try {
      const url = new URL(endpoint ?? '');
      const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) || url.username || url.password || url.hash) throw new Error();
      this.#url = url;
    } catch {
      throw new RpcError('RPC_UNAVAILABLE', 'Configure TROOPER_RPC_URL with an HTTPS endpoint (HTTP only on loopback).');
    }
    this.#requestTimeout = requestTimeout;
  }

  async read(method: Method, params: unknown[] = []): Promise<unknown> {
    if (!METHODS.includes(method) || (method === 'eth_call' && !safeCall(params))) {
      throw new RpcError('RPC_UNAVAILABLE', 'Only the profile’s allowed JSON-RPC reads are supported.');
    }
    const id = ++this.#id;
    for (let attempt = 0; attempt < 2 && !this.#budget.aborted; attempt++) {
      let response: Response | undefined;
      try {
        response = await fetch(this.#url, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'manual',
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
          signal: AbortSignal.any([this.#budget, AbortSignal.timeout(this.#requestTimeout)]),
        });
      } catch {
        if (attempt === 0) { await delay(200); continue; }
      }
      if (!response) break;
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        if (attempt === 0 && (response.status === 429 || [502, 503, 504].includes(response.status))) {
          await delay(200);
          continue;
        }
        break;
      }
      const payload = await readResponse(response).catch(() => null);
      if (typeof payload !== 'object' || payload === null || !('jsonrpc' in payload) || payload.jsonrpc !== '2.0' ||
          !('id' in payload) || payload.id !== id) break;
      if ('error' in payload && !('result' in payload) && typeof payload.error === 'object' && payload.error !== null &&
          'code' in payload.error && typeof payload.error.code === 'number') {
        if (attempt === 0 && payload.error.code === -32005) { await delay(200); continue; }
        throw new RpcError('RPC_UNAVAILABLE', `Provider did not complete ${method}; check its profile and historical read support.`, payload.error.code);
      }
      if ('result' in payload && !('error' in payload)) return payload.result;
      break;
    }
    throw new RpcError('RPC_UNAVAILABLE', `Provider did not return a usable ${method} response.`);
  }
}
