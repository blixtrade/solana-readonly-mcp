// Use the tools in-process, without the stdio transport: handy for tests, scripts, or embedding in your own
// agent loop. One live call to the RPC in SOLANA_RPC_URL (default: public mainnet).
//
//   node examples/library.js
import { createServer } from "solana-readonly-mcp";

const server = createServer({ rpcUrl: process.env.SOLANA_RPC_URL });

const result = await server.callTool("get_balance", { address: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4" });
if (result.isError) console.error(result.content[0].text);
else console.log(result.structuredContent);

// The same thing as a raw JSON-RPC message, the way an MCP client sends it:
const response = await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_balance", arguments: { address: "not-an-address" } } });
console.log(response.result.isError, response.result.content[0].text);
