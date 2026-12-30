// A minimal Solana JSON-RPC client: read-only method allowlist, a per-process rate limiter, a timeout on every
// call, and errors that say what went wrong without ever printing the RPC URL (it often carries an API key).

export const DEFAULT_RPC_URL = "https://api.mainnet-beta.solana.com";
export const DEFAULT_TIMEOUT_MS = 15000;
export const DEFAULT_RPS = 8;

/**
 * The only RPC methods this client will send. Every one of them reads chain state. sendTransaction,
 * simulateTransaction, requestAirdrop and anything else not listed is refused before a request is made.
 */
export const READ_ONLY_METHODS = Object.freeze([
  "getBalance",
  "getTokenAccountsByOwner",
  "getAccountInfo",
  "getTransaction",
  "getSignaturesForAddress",
  "getTokenSupply",
  "getTokenLargestAccounts",
  "getRecentPrioritizationFees",
  "getEpochInfo",
  "getVersion",
  "getHealth",
]);
const ALLOWED = new Set(READ_ONLY_METHODS);

/** Any failure talking to the RPC. `code` is the JSON-RPC error code when the node sent one. */
export class RpcError extends Error {
  constructor(message, { method, code, status, data } = {}) {
    super(message);
    this.name = "RpcError";
    this.method = method;
    this.code = code;
    this.status = status;
    this.data = data;
  }
}
/** The RPC answered with a non-2xx HTTP status and no JSON-RPC error body (403, 429, 5xx...). */
export class RpcHttpError extends RpcError {
  constructor(message, opts) { super(message, opts); this.name = "RpcHttpError"; }
}
/** No answer within the timeout. */
export class RpcTimeoutError extends RpcError {
  constructor(message, opts) { super(message, opts); this.name = "RpcTimeoutError"; }
}

/** "https://mainnet.helius-rpc.com/?api-key=SECRET" -> "mainnet.helius-rpc.com". Safe to print. */
export function redactUrl(url) {
  try { return new URL(url).host || "rpc"; } catch { return "rpc"; }
}

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason);
  const t = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); reject(signal.reason); }, { once: true });
});

/**
 * A timeout signal on a ref'd timer. AbortSignal.timeout() uses an unref'd timer, so when nothing else holds the
 * event loop open (a custom fetch, a stalled stream) Node exits before it fires and the call never settles.
 * Call clear() once the call is done so a finished request does not hold the process open.
 * @param {number} ms
 */
export function timeoutSignal(ms) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(new DOMException(`The operation was aborted due to timeout`, "TimeoutError")), ms);
  return { signal: ac.signal, clear: () => clearTimeout(t) };
}

// AbortSignal.any is Node 20.3+; this keeps Node 20.0 working.
function anySignal(a, b) {
  const ac = new AbortController();
  for (const s of [a, b]) {
    if (s.aborted) { ac.abort(s.reason); break; }
    s.addEventListener("abort", () => ac.abort(s.reason), { once: true });
  }
  return ac.signal;
}

/**
 * Spaces calls evenly: at most `rps` starts per second for this process. Calls queue in order.
 * @param {number} rps
 * @returns {(signal?: AbortSignal) => Promise<void>}
 */
export function createRateLimiter(rps) {
  const interval = 1000 / rps;
  let next = 0;
  return async (signal) => {
    const now = Date.now();
    const at = Math.max(now, next);
    next = at + interval;
    if (at > now) await sleep(at - now, signal);
  };
}

/**
 * @param {{ rpcUrl?: string, timeoutMs?: number, rps?: number, fetch?: typeof fetch }} [options]
 */
export function createRpc(options = {}) {
  const rpcUrl = options.rpcUrl || DEFAULT_RPC_URL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const doFetch = options.fetch || globalThis.fetch;
  const limit = createRateLimiter(options.rps ?? DEFAULT_RPS);
  const host = redactUrl(rpcUrl);
  let id = 0;

  /**
   * @param {string} method @param {any[]} [params] @param {{ signal?: AbortSignal, preserveMaximumFee?: boolean }} [opts]
   */
  async function call(method, params = [], { signal, preserveMaximumFee = false } = {}) {
    if (!ALLOWED.has(method)) throw new RpcError(`refused: ${method} is not a read-only method this server allows`, { method });
    await limit(signal);
    const timer = timeoutSignal(timeoutMs);
    const timeout = timer.signal;
    const combined = signal ? anySignal(signal, timeout) : timeout;
    let status, text;
    try {
      const res = await doFetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
        signal: combined,
      });
      status = res.status;
      text = await res.text();
    } catch (err) {
      if (timeout.aborted && !signal?.aborted) throw new RpcTimeoutError(`${method} timed out after ${timeoutMs} ms (${host})`, { method });
      if (signal?.aborted) throw signal.reason ?? err;
      const why = err?.cause?.code || err?.cause?.message || err?.message || String(err);
      throw new RpcError(`${method}: could not reach ${host} (${why})`, { method });
    } finally {
      timer.clear();
    }
    let body = null;
    try {
      // The parsed mint's maximumFee is a u64. Quoting only unsafe integer
      // values before JSON.parse avoids rounding them on Node 20 as well.
      // Match complete JSON string tokens so quoted text is never rewritten.
      const source = preserveMaximumFee && method === "getAccountInfo"
        ? text.replace(/("(?:\\[\s\S]|[^"\\])*")(\s*:\s*)(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)|"(?:\\[\s\S]|[^"\\])*"/g, (match, key, colon, value) =>
          key && JSON.parse(key) === "maximumFee" && /^\d+$/.test(value) && !Number.isSafeInteger(Number(value))
            ? key + colon + JSON.stringify(value) : match)
        : text;
      body = JSON.parse(source);
    } catch { /* not JSON */ }
    if (body && body.error) {
      const { code, message, data } = body.error;
      throw new RpcError(`${method}: RPC error ${code}: ${message}`, { method, code, status, data });
    }
    if (status < 200 || status >= 300) {
      const hint = status === 429 ? " (rate limited)" : status === 401 || status === 403 ? " (refused: check the API key or plan)" : "";
      throw new RpcHttpError(`${method}: HTTP ${status}${hint} from ${host}`, { method, status });
    }
    if (!body || !("result" in body)) throw new RpcError(`${method}: ${host} did not return a JSON-RPC result`, { method, status });
    return body.result;
  }

  return { call, host, rpcUrl, timeoutMs };
}
