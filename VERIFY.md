# Verification log

Done on 2026-11-17, Windows 11, Node v24.15.0. Live checks used the public endpoint `https://api.mainnet-beta.solana.com` only, one request at a time where the script controls it. Nothing was signed or sent.

## 1. Test suite (offline)

```
$ npm test
ℹ tests 57
ℹ suites 13
ℹ pass 57
ℹ fail 0
```

Ran four times in a row with the same result. The runner counts `test/helpers.js` as one entry (it matches `node --test`'s `test/**` pattern and holds no tests), so there are **56 real tests**:

- `test/protocol.test.js` (41) spawns `bin/cli.js` as a child process, points `SOLANA_RPC_URL` at a mock RPC on `127.0.0.1`, and drives it over stdio: `initialize` → `notifications/initialized` → `ping` → `tools/list` → `tools/call` for **all nine tools**, checking that each `structuredContent` validates against the tool's advertised `outputSchema` and that the text block holds the same JSON. Then: 11 tool-failure cases (`isError`), 9 JSON-RPC error cases (-32700, -32600, -32601, -32602 ×4, batches, string ids), the read-only check on every RPC method the mock received, version negotiation for `2025-03-26`, `2024-11-05` and an unknown version, an RPC timeout, `notifications/cancelled`, and a bad `SOLANA_RPC_URL` (exit code 2).
- `test/unit.test.js` (15): base58 checks, the schema validator, the RPC client (allowlist refuses `sendTransaction`/`simulateTransaction`/`requestAirdrop`/`sendRawTransaction` with zero fetches; JSON-RPC and HTTP errors; timeout; API key absent from error messages), rate limiter, `formatUnits`, percentiles, transaction summary checked against the raw balances, the `getTransaction` version fallbacks, `getHealth` -32005 → `unhealthy`, `configFromEnv`.

### Fixtures

`test/fixtures/*.json` are raw responses from the public mainnet RPC captured on 2026-11-17 (`{ status, body }`), unedited: USDC and PYUSD mint accounts, a wallet account, a missing account, `getBalance`, `getTokenAccountsByOwner` for both token programs, a version-1 `getTransaction` (`5eJQVYWM...`), the `-32015` error the node returns when asked for that transaction with `maxSupportedTransactionVersion: 0`, `getSignaturesForAddress`, `getRecentPrioritizationFees`, `getEpochInfo`, `getVersion`, `getHealth`, and the public endpoint's refusal of `getTokenLargestAccounts` (HTTP 429, `{"code":429,"message":"Too many requests for a specific RPC call"}`).

Synthetic, and labelled so in `test/helpers.js`: a successful `getTokenLargestAccounts` answer (the public RPC would not give a real one), `getTokenSupply` built from the real USDC mint fixture, and a failed copy of the real transaction (`meta.err` set).

Two things the captures taught that changed the code: mainnet now has **version 1 transactions** (the node refused `maxSupportedTransactionVersion: 0` with -32015), so `get_transaction` asks for version 1 and steps to whatever version the node names; and the network-wide `getRecentPrioritizationFees` sample was **all zeros** over 150 slots, so the tool description says these are per-slot floors.

## 2. Live smoke: `node examples/smoke.js` (public mainnet)

Run once. 6 RPC requests (3 for `get_slot_and_health`, 2 for the mint, 1 for fees), 1.5 s between tools.

```
solana-readonly-mcp 1.0.0 on stdio, read-only, rpc api.mainnet-beta.solana.com
initialize -> protocol 2025-06-18, server solana-readonly-mcp 1.0.0
tools/list -> 9 tools: get_balance, get_token_accounts, get_account_info, get_transaction, get_signatures, get_token_supply_and_authorities, get_largest_token_holders, get_priority_fees, get_slot_and_health

get_slot_and_health ->
{
  "rpc": "api.mainnet-beta.solana.com",
  "slot": 470681538,
  "blockHeight": 448696328,
  "epoch": 1089,
  "slotIndex": 233538,
  "slotsInEpoch": 432000,
  "epochProgressPct": 54.06,
  "transactionCount": 567154095787,
  "solanaCore": "4.4.0",
  "featureSet": 2681577653,
  "health": "ok",
  "healthDetail": null
}

get_token_supply_and_authorities ->
{
  "mint": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "program": "spl-token",
  "decimals": 6,
  "supply": "9162769848027777",
  "uiSupply": "9162769848.027777",
  "mintAuthority": "BJE5MMbqXjVwjAF7oxwPYXnTXDyspzZyt4vwenNw5ruG",
  "freezeAuthority": "7dGbd2QZcCKcTndnHcTL8q7SMVXAkp688NTQYwrRCrar",
  "mintAuthorityRevoked": false,
  "freezeAuthorityRevoked": false,
  "isInitialized": true,
  "extensions": [],
  "metadata": null,
  "permanentDelegate": null,
  "transferFeeBasisPoints": null,
  "transferHookProgramId": null,
  "closeAuthority": null
}

get_priority_fees ->
{
  "unit": "micro-lamports per compute unit",
  "accounts": [
    "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"
  ],
  "samples": 150,
  "nonZeroSamples": 0,
  "slotFrom": 470681404,
  "slotTo": 470681553,
  "min": 0,
  "median": 0,
  "p75": 0,
  "p90": 0,
  "max": 0,
  "method": "nearest-rank percentiles over one value per slot, as returned by the RPC"
}
```

Exit code 0. The zeros are the RPC's real answer (the Jupiter program id is not write-locked by swaps, and per-slot values are minimums).

## 3. Live: `node examples/library.js` (public mainnet, 1 request)

```
{
  address: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4',
  lamports: 6987116527,
  sol: 6.987116527,
  slot: 470683061
}
true Invalid arguments for get_balance: arguments.address: "not-an-address" is not a valid base58 Solana address (must match ^[1-9A-HJ-NP-Za-km-z]{32,44}$)
```

This is also the README "As a library" snippet (the README shows the first call only; the slot there is from an earlier identical run).

## 4. Inside a real MCP client: Claude Code

The server was registered for one non-interactive run only, through a throwaway config file (no change to any Claude Code settings):

```
$ claude -p "Call the solana get_slot_and_health tool once and reply with only the slot number and the health value, nothing else." \
    --model haiku --strict-mcp-config --mcp-config mcp.json --allowedTools "mcp__solana__get_slot_and_health"
Slot: 470682407
Health: unknown (getHealth RPC 429, rate limited)
```

`mcp.json` was `{"mcpServers":{"solana":{"command":"node","args":["C:/code/blix-oss/repos/solana-mcp/bin/cli.js"],"env":{"SOLANA_RPC_URL":"https://api.mainnet-beta.solana.com"}}}}`. Claude Code started the server, negotiated, listed tools and called one. The public endpoint rate-limited `getHealth` on that call, and the tool reported it as health `unknown` with the reason instead of failing.

## 5. README snippets

| Snippet | How it was run | Result |
|---|---|---|
| `printf ... \| npx -y github:blixvip/solana-readonly-mcp` | Git Bash, with the local folder in place of `github:blixvip/solana-readonly-mcp` (repo not published yet) | `initialize` answered with `2025-06-18`; `get_slot_and_health` returned slot 470682895, health `ok` |
| `npx -y <package>` launch | `npx -y C:\code\blix-oss\repos\solana-readonly-mcp` with `initialize` (2024-11-05) + `tools/list` piped in | Both answered; the `bin` entry works through npx |
| `npx solana-readonly-mcp --help` | `node bin/cli.js --help` and `--version` | Printed usage and `1.0.0` |
| Library snippet | `node examples/library.js` (section 3) | Works, including the bare `"solana-readonly-mcp"` import (package self-reference) |
| `node examples/smoke.js` | Section 2 | Works |

## Not verified

- `npx -y github:blixvip/solana-readonly-mcp` and `claude mcp add solana -- npx -y github:blixvip/solana-readonly-mcp`: the GitHub repo does not exist yet. The same command shape was checked with a local path, and `claude mcp add --help` confirms the `-e KEY=value -- command args` form. `claude mcp add` itself was not run, to leave the user's Claude Code config untouched.
- Claude Desktop and Cursor JSON configs: written to their documented `mcpServers` format, not loaded in either app. The Windows `cmd /c npx` workaround is not tested.
- `get_largest_token_holders` success against a real provider: only the public refusal is real; the success path uses a synthetic answer.
- `index.d.ts`: no TypeScript compiler is installed here and none was downloaded, so the declarations are not type-checked.
- Node 20: only Node 24 was run. The code avoids Node 20.3+ APIs (`AbortSignal.any` is replaced by a small helper).
- Streamable HTTP / SSE transports: not implemented.

## Known limitations

See the README "Limitations" section: read-only by design, public RPC refuses `getTokenLargestAccounts` and rate-limits bursts (seen live on `getHealth`), priority fees are per-slot floors, largest holders are token accounts not wallets, no Metaplex metadata, stdio only, no automatic retries.

## 6. Pages site, MCP Registry entry, editor configs (2026-11-17, second pass)

Repo is now public, so the `github:` commands were run for real this time. Windows 11, Node v24.15.0, Git Bash.

### `server.json` against the official schema

Schema fetched from `https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json` (HTTP 200; the version the registry's own docs use in their npm example). Validated with ajv 8 + ajv-formats, installed in a temp folder (not a dependency of this repo):

```
server.json VALID against https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json
```

Sanity check of the validator: a copy with a 120-character description and no `transport` failed with `must NOT have more than 100 characters` and `must have required property 'transport'`. `test/server-json.test.js` (2 tests, offline) checks name = `package.json` `mcpName`, versions match `package.json` and `SERVER_VERSION`, description <= 100 chars, and that every env var listed is one `configFromEnv` reads. **Not published** to the registry: the registry only accepts packages from npm/PyPI/etc. with ownership proof (`mcpName`), and this package is not on npm yet.

### Every config block in `docs/*.html`, launched as written

A script pulled the 7 `<pre data-config>` blocks out of the three guide pages, `JSON.parse`d each one, and started the server exactly as the block says (command, args, env), sending `initialize` + `notifications/initialized` + `tools/list`. `${input:...}` (VS Code prompt) was replaced with an empty string, `YOUR_KEY` URLs with the public endpoint.

```
give-claude-access-to-solana-data-mcp.html#claude-desktop: JSON ok; launched "npx -y github:blixvip/solana-readonly-mcp" -> solana-readonly-mcp 1.0.1, protocol 2025-06-18, 9 tools, exit 0, 11688 ms
give-claude-access-to-solana-data-mcp.html#claude-desktop-windows: JSON ok; launched "cmd /c npx -y github:blixvip/solana-readonly-mcp" -> solana-readonly-mcp 1.0.1, protocol 2025-06-18, 9 tools, exit 0, 5833 ms
solana-mcp-server-cursor-setup.html#cursor: JSON ok (same entry as one already launched)
solana-mcp-server-cursor-setup.html#cursor-windows: JSON ok (same entry as one already launched)
solana-mcp-server-cursor-setup.html#cursor-own-rpc: JSON ok; launched "npx -y github:blixvip/solana-readonly-mcp" -> ... 9 tools, exit 0, 5534 ms
solana-mcp-server-vscode-windsurf.html#vscode: JSON ok; launched "npx -y github:blixvip/solana-readonly-mcp" -> ... 9 tools, exit 0, 8093 ms; stderr: ... rpc api.mainnet-beta.solana.com
solana-mcp-server-vscode-windsurf.html#windsurf: JSON ok (same entry as one already launched)
7 config blocks checked
```

The VS Code run also shows that an empty `SOLANA_RPC_URL` (prompt left blank) falls back to the public endpoint, as the page says.

### Shell snippets on the pages

| Snippet | Result |
|---|---|
| `printf ... \| npx -y github:blixvip/solana-readonly-mcp` (landing + Claude guide) | `initialize` answered `2025-06-18`; `get_slot_and_health` returned slot 470717938, health `ok` |
| `npx -y github:blixvip/solana-readonly-mcp --help` (Cursor guide) | printed usage |
| `claude mcp add solana -- npx -y github:blixvip/solana-readonly-mcp` and the `-e SOLANA_RPC_URL=...` form, then `claude mcp list` | both `✔ Connected`; removed again with `claude mcp remove ... -s local` |
| `npm install -g github:blixvip/solana-readonly-mcp` (Cursor guide), run with `--prefix` into a temp folder | installed; `solana-readonly-mcp --version` printed `1.0.1` |
| Library snippet on the landing page | same code as `examples/library.js`; live output `{ address: 'JUP6Lkb...', lamports: 6987116527, sol: 6.987116527, slot: 470716396 }` |

### Not verified in this pass

- `code --add-mcp '...'`: not run, because it writes to the VS Code user profile and can open a window. Syntax is from VS Code's MCP configuration reference; the JSON inside it is the same entry launched above.
- The configs were launched by this script, not loaded inside Claude Desktop, Cursor, VS Code or Windsurf themselves. File paths and top-level keys (`servers` + `type` for VS Code, `mcpServers` for the others, `~/.codeium/windsurf/mcp_config.json`, Devin Desktop's `~/.config/devin/mcp_config.json`) come from each product's docs as of 2026-11-17.
