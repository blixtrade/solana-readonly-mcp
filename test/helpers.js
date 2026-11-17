// Test helpers: a mock Solana RPC on 127.0.0.1 that answers from fixtures captured on mainnet, and a small MCP
// client that spawns bin/cli.js and talks newline-delimited JSON-RPC to it.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.join(here, "..");
export const fixture = (name) => JSON.parse(fs.readFileSync(path.join(here, "fixtures", `${name}.json`), "utf8"));

// Addresses that appear in the fixtures.
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const PYUSD = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
export const WALLET = "8emnM6nfVM2ePrYDmZcMkwy8qzDhRFZ5EefCkMsmgByX";
export const MISSING = "Bxp8yhH9zNwxyE4UqxP7a7hgJ5xTZfxNNft7YJJ2VRjT";
export const TX_SIG = fixture("getTransaction").body.result.transaction.signatures[0];
// Real signatures from the fixture list, given made-up roles: one is served a synthetic failed copy of the
// fixture transaction, the other "not found".
export const FAILED_SIG = fixture("getSignaturesForAddress").body.result[1].signature;
export const UNKNOWN_SIG = fixture("getSignaturesForAddress").body.result[2].signature;

const ACCOUNTS = {
  [USDC]: "getAccountInfo-usdc",
  [PYUSD]: "getAccountInfo-pyusd",
  [WALLET]: "getAccountInfo-wallet",
  [MISSING]: "getAccountInfo-missing",
};

/** Start the mock RPC. `mode` can be changed between requests to switch behaviours. */
export async function startMockRpc() {
  const seen = [];
  const mode = { largest: "refuse", hang: null, http500: null };
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const msg = JSON.parse(body);
      seen.push({ method: msg.method, params: msg.params });
      if (mode.hang === msg.method) return; // never answer
      if (mode.http500 === msg.method) { res.writeHead(500, { "content-type": "text/plain" }); return res.end("upstream exploded"); }
      const { status, body: out } = answer(msg, mode);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ ...out, id: msg.id }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  return { url, seen, mode, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

const result = (r) => ({ status: 200, body: { jsonrpc: "2.0", result: r } });

function answer({ method, params = [] }, mode) {
  switch (method) {
    case "getBalance": return fixture("getBalance");
    case "getAccountInfo": {
      const name = ACCOUNTS[params[0]];
      if (!name) return fixture("getAccountInfo-missing");
      const f = fixture(name);
      // The real RPC honours encoding + dataSlice: a base64 head request gets no data bytes back.
      if (params[1]?.encoding === "base64" && f.body.result.value) f.body.result.value.data = ["", "base64"];
      return f;
    }
    case "getTokenAccountsByOwner":
      if (params[0] !== WALLET) return result({ context: { slot: 1 }, value: [] });
      return fixture(params[1].programId.startsWith("Tokenz") ? "getTokenAccountsByOwner-2022" : "getTokenAccountsByOwner-spl");
    case "getTransaction": {
      const [sig, opts] = params;
      if (sig === TX_SIG) return opts.maxSupportedTransactionVersion < 1 ? fixture("getTransaction-v1-unsupported") : fixture("getTransaction");
      if (sig === FAILED_SIG) {
        const f = fixture("getTransaction");
        f.body.result.meta.err = { InstructionError: [2, { Custom: 6001 }] }; // synthetic failure on a real tx shape
        f.body.result.meta.status = { Err: f.body.result.meta.err };
        return f;
      }
      return result(null);
    }
    case "getSignaturesForAddress": {
      const f = fixture("getSignaturesForAddress");
      f.body.result = f.body.result.slice(0, params[1]?.limit ?? 1000);
      return f;
    }
    case "getTokenLargestAccounts":
      if (mode.largest === "refuse") return fixture("getTokenLargestAccounts"); // real public-RPC refusal (HTTP 429)
      // Synthetic success (the public RPC would not serve a real one). Amounts sum below the USDC fixture supply.
      return result({ context: { slot: 1 }, value: [
        { address: "3emsAVdmGKERbHjmGfQ6oZ1e35dkf5iYcS6U4CPKFVaa", amount: "916833066821738", decimals: 6, uiAmount: 916833066.821738, uiAmountString: "916833066.821738" },
        { address: "7VHUFJHWu2CuExkJcJrzhQPJ2oygupTWkL2A2For4BmE", amount: "458416533410869", decimals: 6, uiAmount: 458416533.410869, uiAmountString: "458416533.410869" },
      ] });
    case "getTokenSupply": {
      const info = fixture("getAccountInfo-usdc").body.result.value.data.parsed.info; // supply/decimals of the real mint
      return result({ context: { slot: 1 }, value: { amount: info.supply, decimals: info.decimals, uiAmountString: String(Number(info.supply) / 1e6) } });
    }
    case "getRecentPrioritizationFees": return fixture("getRecentPrioritizationFees");
    case "getEpochInfo": return fixture("getEpochInfo");
    case "getVersion": return fixture("getVersion");
    case "getHealth": return fixture("getHealth");
    default: return { status: 200, body: { jsonrpc: "2.0", error: { code: -32601, message: "Method not found" } } };
  }
}

/** Spawn the stdio server. Returns a client with request(), notify(), raw(), and close(). */
export function startServer(env = {}) {
  const child = spawn(process.execPath, [path.join(ROOT, "bin", "cli.js")], {
    env: { ...process.env, SOLANA_MCP_RPS: "1000", ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const waiting = new Map();
  const unsolicited = [];
  const lines = [];
  let stderr = "";
  let buf = "";
  let nextId = 1;
  child.stderr.on("data", (c) => (stderr += c));
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      lines.push(line);
      const msg = JSON.parse(line); // every stdout line must be JSON
      const key = Array.isArray(msg) ? "batch" : JSON.stringify(msg.id);
      const w = waiting.get(key);
      if (w) { waiting.delete(key); w(msg); } else unsolicited.push(msg);
    }
  });
  const exited = new Promise((r) => child.on("exit", (code) => r(code)));
  const wait = (key, ms = 5000) => new Promise((resolve, reject) => {
    const t = setTimeout(() => { waiting.delete(key); reject(new Error(`no response for ${key}; stderr: ${stderr}`)); }, ms);
    waiting.set(key, (m) => { clearTimeout(t); resolve(m); });
  });
  return {
    child, lines, unsolicited, get stderr() { return stderr; },
    request(method, params, id = nextId++) {
      const p = wait(JSON.stringify(id));
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }) + "\n");
      return p;
    },
    notify(method, params) { child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) }) + "\n"); },
    /** Write a raw line; resolves with the response whose id is `expectId` (use null for parse errors). */
    raw(line, expectId = null) { const p = wait(expectId === "batch" ? "batch" : JSON.stringify(expectId)); child.stdin.write(line + "\n"); return p; },
    call(name, args) { return this.request("tools/call", { name, arguments: args }); },
    async close() { child.stdin.end(); return exited; },
  };
}
