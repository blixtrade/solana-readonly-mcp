// stdio transport: one JSON-RPC message per line on stdin, one per line on stdout. Nothing else is ever written
// to stdout; diagnostics go to stderr.
import { createServer } from "./server.js";
import { DEFAULT_RPC_URL, DEFAULT_TIMEOUT_MS, DEFAULT_RPS } from "./rpc.js";

/**
 * Read configuration from environment variables. Throws on values that cannot be right.
 * @param {Record<string, string | undefined>} [env]
 */
export function configFromEnv(env = process.env) {
  const num = (name, fallback, min, max) => {
    const raw = env[name];
    if (raw === undefined || raw === "") return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${name} must be a number between ${min} and ${max} (got "${raw}")`);
    return n;
  };
  const rpcUrl = env.SOLANA_RPC_URL || DEFAULT_RPC_URL;
  let parsed;
  try { parsed = new URL(rpcUrl); } catch { throw new Error("SOLANA_RPC_URL is not a valid URL"); }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("SOLANA_RPC_URL must be an http(s) URL");
  return {
    rpcUrl,
    timeoutMs: num("SOLANA_MCP_TIMEOUT_MS", DEFAULT_TIMEOUT_MS, 100, 300000),
    rps: num("SOLANA_MCP_RPS", DEFAULT_RPS, 0.1, 1000),
  };
}

/**
 * Serve MCP over newline-delimited stdio until the input ends. Requests run concurrently; each response is
 * written as soon as it is ready. Resolves after the last response has been written.
 * @param {object} [options] createServer options plus { input, output, log }
 */
export function serveStdio(options = {}) {
  const input = options.input || process.stdin;
  const output = options.output || process.stdout;
  const log = options.log || ((line) => process.stderr.write(line + "\n"));
  const server = createServer(options);
  const pending = new Set();
  let buffer = "";

  const write = (line) => { if (line) output.write(line + "\n"); };
  const handle = (line) => {
    const p = server.handleLine(line).then(write, (err) => log(`solana-readonly-mcp: ${err?.message || err}`));
    pending.add(p);
    p.finally(() => pending.delete(p));
  };

  input.setEncoding?.("utf8");
  input.on("data", (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      handle(line.replace(/\r$/, ""));
    }
  });

  return new Promise((resolve) => {
    input.on("end", async () => {
      if (buffer.trim()) handle(buffer);
      buffer = "";
      while (pending.size) await Promise.allSettled([...pending]);
      resolve(server);
    });
  });
}
