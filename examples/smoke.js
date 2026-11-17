// Live smoke test: starts the server as an MCP client would (a child process on stdio), initializes, lists the
// tools, and calls three of them against the RPC in SOLANA_RPC_URL (default: public mainnet). Slow on purpose:
// one request at a time with a pause between, to be gentle with the public endpoint.
//
//   node examples/smoke.js
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/cli.js", import.meta.url));
const child = spawn(process.execPath, [cli], { stdio: ["pipe", "pipe", "inherit"] });
const waiting = new Map();
let buf = "";
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const msg = JSON.parse(buf.slice(0, nl));
    buf = buf.slice(nl + 1);
    waiting.get(msg.id)?.(msg);
  }
});
let id = 0;
const request = (method, params) => new Promise((resolve) => {
  const myId = ++id;
  waiting.set(myId, resolve);
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: myId, method, params }) + "\n");
});
const pause = () => new Promise((r) => setTimeout(r, 1500));

const init = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "1.0.0" } });
child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
console.log(`initialize -> protocol ${init.result.protocolVersion}, server ${init.result.serverInfo.name} ${init.result.serverInfo.version}`);
const list = await request("tools/list", {});
console.log(`tools/list -> ${list.result.tools.length} tools: ${list.result.tools.map((t) => t.name).join(", ")}`);

const calls = [
  ["get_slot_and_health", {}],
  ["get_token_supply_and_authorities", { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }], // USDC
  ["get_priority_fees", { accounts: ["JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"] }], // Jupiter v6 program
];
let failed = 0;
for (const [name, args] of calls) {
  await pause();
  const r = await request("tools/call", { name, arguments: args });
  if (r.error || r.result.isError) { failed++; console.log(`\n${name} FAILED: ${r.error?.message ?? r.result.content[0].text}`); continue; }
  console.log(`\n${name} ->`);
  console.log(JSON.stringify(r.result.structuredContent, null, 2));
}
child.stdin.end();
process.exitCode = failed ? 1 : 0;
