// End-to-end over stdio: spawns bin/cli.js as a child process, points it at a mock Solana RPC on 127.0.0.1 that
// answers from fixtures captured on mainnet, and drives initialize -> tools/list -> tools/call for every tool,
// then the error cases. Fully offline.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startMockRpc, startServer, USDC, PYUSD, WALLET, MISSING, TX_SIG, FAILED_SIG, UNKNOWN_SIG } from "./helpers.js";
import { validateSchema, READ_ONLY_METHODS } from "../src/index.js";

let rpc, s, tools;
const init = (client, protocolVersion = "2025-06-18") =>
  client.request("initialize", { protocolVersion, capabilities: {}, clientInfo: { name: "test", version: "0" } });

before(async () => {
  rpc = await startMockRpc();
  s = startServer({ SOLANA_RPC_URL: rpc.url });
});
after(async () => {
  assert.equal(await s.close(), 0, "server exits 0 when stdin closes");
  await rpc.close();
});

describe("lifecycle", () => {
  test("initialize negotiates 2025-06-18 and states the read-only safety model", async () => {
    const r = await init(s);
    assert.equal(r.jsonrpc, "2.0");
    assert.equal(r.result.protocolVersion, "2025-06-18");
    assert.deepEqual(r.result.capabilities, { tools: { listChanged: false } });
    assert.equal(r.result.serverInfo.name, "solana-readonly-mcp");
    assert.equal(r.result.serverInfo.version, "1.0.2");
    assert.match(r.result.instructions, /no private keys/);
    assert.match(r.result.instructions, /cannot sign/);
    s.notify("notifications/initialized");
  });

  test("ping answers {} and notifications get no reply", async () => {
    s.notify("notifications/initialized");
    s.notify("notifications/something-unknown", { x: 1 });
    const r = await s.request("ping");
    assert.deepEqual(r.result, {});
    assert.equal(s.unsolicited.length, 0, "no message was sent for the notifications");
  });

  test("stderr carries the startup line, with the RPC host only", () => {
    assert.match(s.stderr, /solana-readonly-mcp 1.0.2 on stdio, read-only, rpc 127\.0\.0\.1:\d+/);
  });
});

describe("tools/list", () => {
  test("lists the nine tools with input and output schemas and read-only annotations", async () => {
    const r = await s.request("tools/list", {});
    tools = r.result.tools;
    assert.deepEqual(tools.map((t) => t.name).sort(), [
      "get_account_info", "get_balance", "get_largest_token_holders", "get_priority_fees", "get_signatures",
      "get_slot_and_health", "get_token_accounts", "get_token_supply_and_authorities", "get_transaction",
    ]);
    for (const t of tools) {
      assert.equal(t.inputSchema.type, "object", t.name);
      assert.equal(t.inputSchema.additionalProperties, false, t.name);
      assert.equal(t.outputSchema.type, "object", t.name);
      assert.ok(t.title && t.description.length > 40, t.name);
      assert.equal(t.annotations.readOnlyHint, true, t.name);
    }
  });
});

describe("tools/call: every tool against fixtures", () => {
  // Calls the tool, checks it succeeded, that structuredContent matches the advertised outputSchema, and that the
  // text block is the same data serialized.
  async function ok(name, args) {
    const r = await s.call(name, args);
    assert.ok(r.result, JSON.stringify(r));
    assert.notEqual(r.result.isError, true, r.result.content?.[0]?.text);
    const out = r.result.structuredContent;
    const schema = tools.find((t) => t.name === name).outputSchema;
    assert.deepEqual(validateSchema(out, schema), [], `${name} output matches its outputSchema`);
    assert.equal(r.result.content[0].type, "text");
    assert.deepEqual(JSON.parse(r.result.content[0].text), out);
    return out;
  }

  test("get_balance", async () => {
    const o = await ok("get_balance", { address: WALLET });
    assert.equal(o.lamports, 7805339148);
    assert.equal(o.sol, 7.805339148);
  });

  test("get_token_accounts: both token programs, zero balances hidden by default", async () => {
    const o = await ok("get_token_accounts", { owner: WALLET });
    assert.equal(o.totalAccounts, 52);
    assert.equal(o.zeroBalanceHidden, 11);
    assert.equal(o.returned, 41);
    assert.ok(o.accounts.some((a) => a.program === "spl-token-2022" && a.mint === "Cx3QgWgkjETccpxiz3zbnDrVhZH1K5iSnb7Deex4HsWP" && a.uiAmount === "0.000000001"));
    assert.ok(o.accounts.every((a) => a.amount !== "0"));
    const seen = rpc.seen.filter((x) => x.method === "getTokenAccountsByOwner").map((x) => x.params[1].programId);
    assert.ok(seen.includes("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") && seen.includes("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"));
    const all = await ok("get_token_accounts", { owner: WALLET, includeZero: true, limit: 5 });
    assert.equal(all.returned, 5);
    assert.equal(all.truncated, true);
  });

  test("get_account_info: parsed mint, plain wallet, missing account", async () => {
    const mint = await ok("get_account_info", { address: USDC });
    assert.equal(mint.exists, true);
    assert.equal(mint.ownerName, "Token Program");
    assert.equal(mint.dataSize, 82);
    assert.equal(mint.parsed.type, "mint");
    assert.equal(mint.parsed.info.decimals, 6);
    const wallet = await ok("get_account_info", { address: WALLET });
    assert.equal(wallet.owner, "11111111111111111111111111111111");
    assert.equal(wallet.dataSize, 0);
    assert.equal(wallet.parsed, null);
    const missing = await ok("get_account_info", { address: MISSING });
    assert.equal(missing.exists, false);
    // The first request for any account asks for zero data bytes, so large accounts are never downloaded.
    const head = rpc.seen.find((x) => x.method === "getAccountInfo");
    assert.deepEqual(head.params[1].dataSlice, { offset: 0, length: 0 });
  });

  test("get_transaction: v1 transaction summary from meta", async () => {
    const o = await ok("get_transaction", { signature: TX_SIG });
    assert.equal(o.status, "success");
    assert.equal(o.version, 1);
    assert.equal(o.fee, 9000);
    assert.equal(o.feePayer, WALLET);
    assert.deepEqual(o.signers, [WALLET]);
    assert.ok(o.programs.some((p) => p.name === "pump.fun" && p.innerInstructions === 2));
    assert.ok(o.solChanges.length > 0);
    assert.ok(o.solChanges.some((c) => c.account === WALLET));
    assert.equal(o.solChanges.reduce((a, c) => a + c.changeLamports, 0), -o.fee, "SOL changes net to minus the fee");
    assert.ok(o.tokenChanges.length > 0);
    for (const c of o.tokenChanges) assert.notEqual(c.change, "0");
    const asked = rpc.seen.filter((x) => x.method === "getTransaction" && x.params[0] === TX_SIG).map((x) => x.params[1].maxSupportedTransactionVersion);
    assert.deepEqual(asked, [1], "asked once, with maxSupportedTransactionVersion 1");
  });

  test("get_transaction: failed transaction reports status and error", async () => {
    const o = await ok("get_transaction", { signature: FAILED_SIG });
    assert.equal(o.status, "failed");
    assert.deepEqual(o.error, { InstructionError: [2, { Custom: 6001 }] });
  });

  test("get_signatures", async () => {
    const o = await ok("get_signatures", { address: USDC, limit: 2 });
    assert.equal(o.count, 2);
    assert.equal(o.signatures[0].status, "success");
    assert.match(o.signatures[0].time, /^\d{4}-\d\d-\d\dT/);
    const last = rpc.seen.filter((x) => x.method === "getSignaturesForAddress").at(-1);
    assert.equal(last.params[1].limit, 2);
  });

  test("get_token_supply_and_authorities: classic SPL and Token-2022 with extensions", async () => {
    const seenBefore = rpc.seen.length;
    const usdc = await ok("get_token_supply_and_authorities", { mint: USDC });
    assert.ok(!rpc.seen.slice(seenBefore).some(x => x.method === "getEpochInfo"));
    assert.equal(usdc.transferFeeMaximum, null);
    assert.equal(usdc.transferFeeScheduled, null);
    assert.equal(usdc.program, "spl-token");
    assert.equal(usdc.uiSupply, "9168330668.217383");
    assert.equal(usdc.mintAuthorityRevoked, false);
    assert.deepEqual(usdc.extensions, []);
    assert.equal(usdc.metadata, null);
    const py = await ok("get_token_supply_and_authorities", { mint: PYUSD });
    assert.equal(py.program, "spl-token-2022");
    assert.equal(py.metadata.symbol, "PYUSD");
    assert.equal(py.permanentDelegate, "2apBGMsS6ti9RyF5TwQTDswXBWskiJP2LD4cUEDqYJjk");
    assert.equal(py.transferFeeBasisPoints, 0);
    assert.equal(py.transferFeeMaximum, "0");
    assert.equal(py.transferFeeScheduled, null);
    assert.ok(py.extensions.includes("transferHook"));
  });

  test("get_largest_token_holders: success path (synthetic RPC answer)", async () => {
    rpc.mode.largest = "ok";
    try {
      const o = await ok("get_largest_token_holders", { mint: USDC, limit: 2 });
      assert.equal(o.accounts.length, 2);
      assert.equal(o.accounts[0].pctOfSupply, 10);
      assert.equal(o.accounts[1].pctOfSupply, 5);
      assert.match(o.note, /not wallets/);
    } finally { rpc.mode.largest = "refuse"; }
  });

  test("get_priority_fees", async () => {
    const o = await ok("get_priority_fees", {});
    assert.equal(o.samples, 150);
    assert.equal(o.unit, "micro-lamports per compute unit");
    assert.ok(o.min <= o.median && o.median <= o.p75 && o.p75 <= o.p90 && o.p90 <= o.max);
    await ok("get_priority_fees", { accounts: [USDC] });
    assert.deepEqual(rpc.seen.filter((x) => x.method === "getRecentPrioritizationFees").at(-1).params, [[USDC]]);
  });

  test("get_slot_and_health", async () => {
    const o = await ok("get_slot_and_health", {});
    assert.equal(o.slot, 470678743);
    assert.equal(o.blockHeight, 448693537);
    assert.equal(o.epoch, 1089);
    assert.equal(o.solanaCore, "4.4.0");
    assert.equal(o.health, "ok");
    assert.match(o.rpc, /^127\.0\.0\.1:\d+$/);
  });
});

describe("tool failures come back as isError results", () => {
  const err = async (name, args, pattern) => {
    const r = await s.call(name, args);
    assert.equal(r.result?.isError, true, JSON.stringify(r));
    assert.match(r.result.content[0].text, pattern);
    assert.equal(r.result.structuredContent, undefined);
  };

  test("public RPC refusing getTokenLargestAccounts is explained", () =>
    err("get_largest_token_holders", { mint: USDC }, /refused getTokenLargestAccounts.*429.*SOLANA_RPC_URL/s));
  test("bad base58 character", () => err("get_balance", { address: "0OIl" + "1".repeat(36) }, /is not a valid base58 Solana address/));
  test("right alphabet, wrong length", () => err("get_balance", { address: "1".repeat(33) }, /decodes to \d+ bytes, expected 32/));
  test("a signature is not an address", () => err("get_account_info", { address: TX_SIG }, /is not a valid base58 Solana address/));
  test("missing required argument", () => err("get_balance", {}, /missing required property "address"/));
  test("unknown argument", () => err("get_balance", { address: WALLET, foo: 1 }, /unknown property "foo"/));
  test("limit above 50", () => err("get_signatures", { address: USDC, limit: 51 }, /<= 50/));
  test("wrong type", () => err("get_signatures", { address: USDC, limit: "5" }, /expected integer/));
  test("transaction not found", () => err("get_transaction", { signature: UNKNOWN_SIG }, /Transaction not found/));
  test("a wallet is not a mint", () => err("get_token_supply_and_authorities", { mint: WALLET }, /not a token program/));
  test("HTTP 500 from the RPC", async () => {
    rpc.mode.http500 = "getBalance";
    try { await err("get_balance", { address: WALLET }, /HTTP 500/); } finally { rpc.mode.http500 = null; }
  });
});

describe("JSON-RPC protocol errors", () => {
  test("parse error -32700 with id null", async () => {
    const r = await s.raw("{not json", null);
    assert.equal(r.error.code, -32700);
    assert.equal(r.id, null);
  });
  test("invalid request -32600", async () => {
    const r = await s.raw(JSON.stringify({ id: 77, method: "ping" }), 77);
    assert.equal(r.error.code, -32600);
  });
  test("method not found -32601", async () => {
    const r = await s.request("resources/list", {});
    assert.equal(r.error.code, -32601);
  });
  test("unknown tool -32602", async () => {
    const r = await s.call("send_sol", { to: WALLET });
    assert.equal(r.error.code, -32602);
    assert.match(r.error.message, /Unknown tool: send_sol/);
  });
  test("tools/call without a name -32602", async () => {
    const r = await s.request("tools/call", {});
    assert.equal(r.error.code, -32602);
  });
  test("tools/call with non-object arguments -32602", async () => {
    const r = await s.request("tools/call", { name: "get_balance", arguments: [WALLET] });
    assert.equal(r.error.code, -32602);
  });
  test("initialize without protocolVersion -32602", async () => {
    const r = await s.request("initialize", { capabilities: {} });
    assert.equal(r.error.code, -32602);
  });
  test("batch of two pings answered as an array; empty batch rejected", async () => {
    const r = await s.raw(JSON.stringify([{ jsonrpc: "2.0", id: "a", method: "ping" }, { jsonrpc: "2.0", id: "b", method: "ping" }]), "batch");
    assert.deepEqual(r.map((x) => x.id).sort(), ["a", "b"]);
    const e = await s.raw("[]", null);
    assert.equal(e.error.code, -32600);
  });
  test("string ids are echoed back", async () => {
    const r = await s.request("ping", undefined, "req-xyz");
    assert.equal(r.id, "req-xyz");
  });
});

describe("safety", () => {
  test("every RPC method the server sent is on the read-only list", () => {
    const methods = new Set(rpc.seen.map((x) => x.method));
    assert.ok(methods.size >= 8);
    for (const m of methods) assert.ok(READ_ONLY_METHODS.includes(m), m);
    assert.ok(!READ_ONLY_METHODS.some((m) => /send|simulate|airdrop/i.test(m)));
  });
});

describe("protocol version negotiation", () => {
  test("2025-03-26: annotations, no outputSchema or structuredContent", async () => {
    const c = startServer({ SOLANA_RPC_URL: rpc.url });
    try {
      assert.equal((await init(c, "2025-03-26")).result.protocolVersion, "2025-03-26");
      const list = (await c.request("tools/list")).result.tools;
      assert.ok(list.every((t) => t.annotations?.readOnlyHint === true && !("outputSchema" in t) && !("title" in t)));
      const r = await c.call("get_balance", { address: WALLET });
      assert.equal(r.result.structuredContent, undefined);
      assert.equal(JSON.parse(r.result.content[0].text).lamports, 7805339148);
    } finally { await c.close(); }
  });
  test("2024-11-05: plain tools, no annotations", async () => {
    const c = startServer({ SOLANA_RPC_URL: rpc.url });
    try {
      const r = await init(c, "2024-11-05");
      assert.equal(r.result.protocolVersion, "2024-11-05");
      assert.equal(r.result.serverInfo.title, undefined);
      const list = (await c.request("tools/list")).result.tools;
      assert.ok(list.every((t) => !("annotations" in t) && !("outputSchema" in t)));
    } finally { await c.close(); }
  });
  test("unknown version: server answers with its latest", async () => {
    const c = startServer({ SOLANA_RPC_URL: rpc.url });
    try { assert.equal((await init(c, "2099-01-01")).result.protocolVersion, "2025-06-18"); } finally { await c.close(); }
  });
});

describe("timeouts, cancellation, config", () => {
  test("RPC timeout becomes an isError result", async () => {
    const c = startServer({ SOLANA_RPC_URL: rpc.url, SOLANA_MCP_TIMEOUT_MS: "300" });
    rpc.mode.hang = "getBalance";
    try {
      await init(c);
      const r = await c.call("get_balance", { address: WALLET });
      assert.equal(r.result.isError, true);
      assert.match(r.result.content[0].text, /timed out after 300 ms/);
    } finally { rpc.mode.hang = null; await c.close(); }
  });

  test("notifications/cancelled stops a request and no response is sent for it", async () => {
    const c = startServer({ SOLANA_RPC_URL: rpc.url, SOLANA_MCP_TIMEOUT_MS: "20000" });
    rpc.mode.hang = "getBalance";
    try {
      await init(c);
      c.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 999, method: "tools/call", params: { name: "get_balance", arguments: { address: WALLET } } }) + "\n");
      await new Promise((r) => setTimeout(r, 150));
      c.notify("notifications/cancelled", { requestId: 999, reason: "user hit stop" });
      await c.request("ping");
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(c.unsolicited.length, 0);
      assert.ok(!c.lines.some((l) => JSON.parse(l).id === 999));
    } finally { rpc.mode.hang = null; await c.close(); }
  });

  test("a non-http SOLANA_RPC_URL exits with code 2 and a message", async () => {
    const c = startServer({ SOLANA_RPC_URL: "ftp://example.com" });
    const code = await c.close();
    assert.equal(code, 2);
    assert.match(c.stderr, /SOLANA_RPC_URL must be an http\(s\) URL/);
  });
});
