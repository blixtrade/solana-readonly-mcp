#!/usr/bin/env node
// solana-readonly-mcp over stdio. An MCP client (Claude Code, Claude Desktop, Cursor...) starts this process and talks
// JSON-RPC to it on stdin/stdout. Run it by hand with --help to see the configuration.
import { serveStdio, configFromEnv, SERVER_VERSION, redactUrl, TOOLS } from "../src/index.js";

const arg = process.argv[2];
if (arg === "--version" || arg === "-v") {
  process.stdout.write(SERVER_VERSION + "\n");
  process.exit(0);
}
if (arg === "--help" || arg === "-h") {
  process.stdout.write(`solana-readonly-mcp ${SERVER_VERSION}: read-only Solana MCP server over stdio. Holds no keys; cannot sign.

Usage: an MCP client starts it, e.g.
  claude mcp add solana -- npx -y github:blixvip/solana-readonly-mcp

Environment:
  SOLANA_RPC_URL         RPC endpoint (default https://api.mainnet-beta.solana.com)
  SOLANA_MCP_TIMEOUT_MS  per-request timeout in ms (default 15000)
  SOLANA_MCP_RPS         max RPC requests per second from this process (default 8)

Tools: ${TOOLS.map((t) => t.name).join(", ")}
`);
  process.exit(0);
}

let config;
try {
  config = configFromEnv();
} catch (err) {
  process.stderr.write(`solana-readonly-mcp: ${err.message}\n`);
  process.exit(2);
}
process.stderr.write(`solana-readonly-mcp ${SERVER_VERSION} on stdio, read-only, rpc ${redactUrl(config.rpcUrl)}\n`);
await serveStdio(config);
