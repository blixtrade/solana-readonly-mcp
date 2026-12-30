// Unit tests for the pieces under the protocol: validation, the RPC client, formatting and the transaction
// version fallback. No network.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  assertAddress, assertSignature, validateSchema, InvalidInputError, createRpc, createRateLimiter, redactUrl,
  RpcError, RpcHttpError, RpcTimeoutError, formatUnits, percentile, summarizeTransaction, createServer, configFromEnv,
  DEFAULT_RPC_URL,
} from "../src/index.js";
import { fixture, TX_SIG, WALLET } from "./helpers.js";

const fakeFetch = (handler) => async (url, init) => {
  const out = await handler(JSON.parse(init.body), init);
  return { status: out.status ?? 200, text: async () => (typeof out.body === "string" ? out.body : JSON.stringify(out.body)) };
};

describe("validation", () => {
  test("addresses and signatures", () => {
    assert.equal(assertAddress(WALLET), WALLET);
    assert.equal(assertAddress("11111111111111111111111111111111"), "11111111111111111111111111111111");
    assert.equal(assertSignature(TX_SIG), TX_SIG);
    assert.throws(() => assertAddress(TX_SIG), /expected 32/);
    assert.throws(() => assertSignature(WALLET), /expected 64/);
    assert.throws(() => assertAddress("not-base58!"), InvalidInputError);
    assert.throws(() => assertAddress(42), /base58 address string/);
  });
  test("schema subset", () => {
    const schema = { type: "object", properties: { a: { type: "integer", minimum: 1, maximum: 3 }, b: { type: ["string", "null"] }, c: { type: "array", items: { type: "string", pattern: "^x" }, maxItems: 2 } }, required: ["a"], additionalProperties: false };
    assert.deepEqual(validateSchema({ a: 2, b: null, c: ["x1"] }, schema), []);
    assert.equal(validateSchema({ a: 4 }, schema).length, 1);
    assert.equal(validateSchema({ a: 1.5 }, schema).length, 1);
    assert.equal(validateSchema({}, schema).length, 1);
    assert.equal(validateSchema({ a: 1, z: 1 }, schema).length, 1);
    assert.equal(validateSchema({ a: 1, c: ["y", "x", "x"] }, schema).length, 2);
    assert.deepEqual(validateSchema(3, { type: "number" }), [], "an integer is a number");
  });
});

describe("rpc client", () => {
  test("refuses methods that are not read-only, before any request", async () => {
    let called = 0;
    const rpc = createRpc({ fetch: fakeFetch(() => { called++; return { body: { result: "x" } }; }) });
    for (const m of ["sendTransaction", "simulateTransaction", "requestAirdrop", "sendRawTransaction"]) {
      await assert.rejects(rpc.call(m, []), /not a read-only method/);
    }
    assert.equal(called, 0);
  });
  test("JSON-RPC error keeps the code; HTTP status maps to RpcHttpError", async () => {
    const rpc = createRpc({ fetch: fakeFetch((m) => (m.method === "getHealth" ? { body: { error: { code: -32005, message: "Node is unhealthy" } } } : { status: 429, body: "slow down" })) });
    await assert.rejects(rpc.call("getHealth"), (e) => e instanceof RpcError && e.code === -32005);
    await assert.rejects(rpc.call("getVersion"), (e) => e instanceof RpcHttpError && e.status === 429 && /rate limited/.test(e.message));
  });
  test("timeouts, and the API key never appears in errors", async () => {
    const rpc = createRpc({ rpcUrl: "https://rpc.example.invalid/?api-key=SECRET123", timeoutMs: 50, fetch: (u, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(init.signal.reason))) });
    await assert.rejects(rpc.call("getVersion"), (e) => e instanceof RpcTimeoutError && !e.message.includes("SECRET123") && e.message.includes("rpc.example.invalid"));
    const down = createRpc({ rpcUrl: "https://rpc.example.invalid/?api-key=SECRET123", fetch: async () => { throw new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } }); } });
    await assert.rejects(down.call("getVersion"), (e) => !e.message.includes("SECRET123") && /ENOTFOUND/.test(e.message));
    assert.equal(redactUrl("https://mainnet.helius-rpc.com/?api-key=abc"), "mainnet.helius-rpc.com");
  });
  test("rate limiter spaces calls", async () => {
    const acquire = createRateLimiter(50); // 20 ms apart
    const t0 = Date.now();
    for (let i = 0; i < 5; i++) await acquire();
    assert.ok(Date.now() - t0 >= 75, `took ${Date.now() - t0} ms`);
  });
  test("defaults", () => {
    assert.equal(createRpc().rpcUrl, DEFAULT_RPC_URL);
    assert.equal(createRpc().host, "api.mainnet-beta.solana.com");
  });
});

describe("formatting", () => {
  test("formatUnits", () => {
    assert.equal(formatUnits(1500000n, 6), "1.5");
    assert.equal(formatUnits(-5n, 9), "-0.000000005");
    assert.equal(formatUnits(42n, 0), "42");
    assert.equal(formatUnits(0n, 6), "0");
  });
  test("nearest-rank percentile", () => {
    const xs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    assert.equal(percentile(xs, 50), 5);
    assert.equal(percentile(xs, 75), 8);
    assert.equal(percentile(xs, 90), 9);
    assert.equal(percentile(xs, 100), 10);
    assert.equal(percentile([], 50), null);
  });
  test("summarizeTransaction: token changes net to the RPC's balances", () => {
    const tx = fixture("getTransaction").body.result;
    const sum = summarizeTransaction(TX_SIG, tx);
    const pre = new Map(tx.meta.preTokenBalances.map((b) => [b.accountIndex, BigInt(b.uiTokenAmount.amount)]));
    for (const b of tx.meta.postTokenBalances) {
      const diff = BigInt(b.uiTokenAmount.amount) - (pre.get(b.accountIndex) ?? 0n);
      const row = sum.tokenChanges.find((c) => c.tokenAccount === tx.transaction.message.accountKeys[b.accountIndex].pubkey && c.mint === b.mint);
      if (diff === 0n) assert.equal(row, undefined);
      else assert.equal(row.change, formatUnits(diff, b.uiTokenAmount.decimals));
    }
    const lamports = tx.meta.postBalances.reduce((a, b) => a + b, 0) - tx.meta.preBalances.reduce((a, b) => a + b, 0);
    assert.equal(lamports, -tx.meta.fee, "the fixture conserves lamports apart from the fee");
  });
});

describe("getTransaction version fallback", () => {
  const tx = fixture("getTransaction").body.result;
  const serverWith = (call) => createServer({ rpc: { host: "fake", call } });

  test("node that does not know version 1 -> retried with 0", async () => {
    const asked = [];
    const s = serverWith(async (method, params) => {
      asked.push(params[1].maxSupportedTransactionVersion);
      if (params[1].maxSupportedTransactionVersion === 1) throw new RpcError("getTransaction: RPC error -32602: Invalid params: unknown transaction version", { code: -32602 });
      return tx;
    });
    const r = await s.callTool("get_transaction", { signature: TX_SIG });
    assert.notEqual(r.isError, true, r.content[0].text);
    assert.deepEqual(asked, [1, 0]);
  });
  test("node asking for a newer version -> retried with the version it names", async () => {
    const asked = [];
    const s = serverWith(async (method, params) => {
      asked.push(params[1].maxSupportedTransactionVersion);
      if (params[1].maxSupportedTransactionVersion === 1) throw new RpcError('getTransaction: RPC error -32015: Transaction version (2) is not supported by the requesting client. Please try the request again with the following configuration parameter: "maxSupportedTransactionVersion": 2', { code: -32015 });
      return tx;
    });
    await s.callTool("get_transaction", { signature: TX_SIG });
    assert.deepEqual(asked, [1, 2]);
  });
  test("getHealth -32005 is reported as unhealthy, not as a failure", async () => {
    const s = serverWith(async (method) => {
      if (method === "getEpochInfo") return fixture("getEpochInfo").body.result;
      if (method === "getVersion") return fixture("getVersion").body.result;
      throw new RpcError("getHealth: RPC error -32005: Node is behind by 120 slots", { code: -32005 });
    });
    const r = await s.callTool("get_slot_and_health", {});
    assert.equal(r.structuredContent.health, "unhealthy");
    assert.match(r.structuredContent.healthDetail, /behind/);
  });
});

describe("configFromEnv", () => {
  test("defaults and overrides", () => {
    assert.deepEqual(configFromEnv({}), { rpcUrl: DEFAULT_RPC_URL, timeoutMs: 15000, rps: 8 });
    assert.deepEqual(configFromEnv({ SOLANA_RPC_URL: "http://127.0.0.1:8899", SOLANA_MCP_TIMEOUT_MS: "5000", SOLANA_MCP_RPS: "2" }), { rpcUrl: "http://127.0.0.1:8899", timeoutMs: 5000, rps: 2 });
  });
  test("bad values throw", () => {
    assert.throws(() => configFromEnv({ SOLANA_MCP_TIMEOUT_MS: "soon" }), /SOLANA_MCP_TIMEOUT_MS/);
    assert.throws(() => configFromEnv({ SOLANA_RPC_URL: "not a url" }), /not a valid URL/);
  });
});

describe("current Token-2022 transfer fee (#18)", () => {
  const PYUSD = "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo";
  const feeFixture = () => {
    const f = fixture("getAccountInfo-pyusd").body.result;
    const fee = f.value.data.parsed.info.extensions.find(e => e.extension === "transferFeeConfig").state;
    fee.olderTransferFee = { epoch: 1000, transferFeeBasisPoints: 0, maximumFee: 0 };
    fee.newerTransferFee = { epoch: 1091, transferFeeBasisPoints: 500, maximumFee: "18446744073709551615" };
    return f;
  };
  test("uses the current fee before and at or after the activation epoch", async () => {
    for (const epoch of [1089, 1091, 1092]) {
      const seen = [];
      const s = createServer({ rpc: { host: "fake", call: async (method) => {
        seen.push(method);
        if (method === "getAccountInfo") return feeFixture();
        if (method === "getEpochInfo") return { epoch };
        throw new Error("Unexpected mocked method: " + method);
      } } });
      const r = await s.callTool("get_token_supply_and_authorities", { mint: PYUSD });
      assert.notEqual(r.isError, true, r.content[0].text);
      const result = JSON.parse(r.content[0].text);
      assert.equal(result.transferFeeBasisPoints, epoch < 1091 ? 0 : 500);
      assert.equal(result.transferFeeMaximum, epoch < 1091 ? "0" : "18446744073709551615");
      assert.deepEqual(result.transferFeeScheduled, epoch < 1091 ? { epoch: 1091, basisPoints: 500, maximum: "18446744073709551615" } : null);
      assert.deepEqual(seen, ["getAccountInfo", "getAccountInfo", "getEpochInfo"]);
    }
  });
  test("preserves raw RPC uint64 maximumFee before JSON numeric rounding", async () => {
    const f = feeFixture();
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, result: f }).replace('"maximumFee":"18446744073709551615"', '"maximumFee":18446744073709551615');
    const r = createRpc({ rpcUrl: "http://127.0.0.1:9", fetch: fakeFetch(({method}) => ({ body: method === "getEpochInfo" ? { result: { epoch: 1089 } } : body })) });
    const s = createServer({ rpc: r });
    const out = await s.callTool("get_token_supply_and_authorities", { mint: PYUSD });
    assert.notEqual(out.isError, true, out.content[0].text);
    const result = JSON.parse(out.content[0].text);
    assert.equal(result.transferFeeScheduled.maximum, "18446744073709551615");
  });
});

test("fee precision is opt-in and does not rewrite JSON strings or other fields (#18)", async () => {
  const body = '{"result":{"maximumFee":9007199254740993,"nested":{"maximumFee":20},"other":3,"text":"\\"maximumFee\\":99"}}';
  const rpc = createRpc({ rpcUrl: "http://127.0.0.1:9", fetch: fakeFetch(() => ({ body })) });
  const exact = await rpc.call("getAccountInfo", [], { preserveMaximumFee: true });
  assert.equal(exact.maximumFee, "9007199254740993");
  assert.equal(exact.nested.maximumFee, 20);
  assert.equal(exact.other, 3);
  assert.equal(exact.text, '"maximumFee":99');
  const regular = await rpc.call("getAccountInfo");
  assert.equal(typeof regular.maximumFee, "number");
});
