# solana-readonly-mcp API

Two ways in: as an **MCP server** (what an AI client uses, over stdio) and as a **library** (the same tools, in-process). Everything is read-only; no function here takes a key or signs anything.

- [MCP protocol surface](#mcp-protocol-surface)
- [Tools](#tools)
- [Library](#library)
- [Errors](#errors)

## MCP protocol surface

Transport: stdio. One JSON-RPC 2.0 message per line on stdin; one response per line on stdout. Logs go to stderr. Batches (a JSON array of messages) are accepted and answered as an array.

| Method | Kind | Result |
|---|---|---|
| `initialize` | request | `{ protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: { name, version, title? }, instructions }` |
| `notifications/initialized` | notification | none |
| `ping` | request | `{}` |
| `tools/list` | request | `{ tools: [{ name, description, inputSchema, title?, outputSchema?, annotations? }] }` |
| `tools/call` | request | `{ content: [{ type: "text", text }], structuredContent?, isError? }` |
| `notifications/cancelled` | notification | aborts the request named by `params.requestId`; no response is sent for it |

Anything else gets `-32601 Method not found`. Other notifications are ignored.

**Version negotiation.** Supported: `2025-06-18` (latest), `2025-03-26`, `2024-11-05`. If the client asks for one of these, the server uses it; otherwise it answers with `2025-06-18` and the client decides whether to continue. What changes with the version:

| | 2024-11-05 | 2025-03-26 | 2025-06-18 |
|---|---|---|---|
| tool `annotations` (`readOnlyHint: true`, `openWorldHint: true`) | | yes | yes |
| tool `title`, `outputSchema`; `serverInfo.title` | | | yes |
| result `structuredContent` | | | yes |
| result `content[0].text` (the same data as JSON) | yes | yes | yes |

**Errors in tools/call.** An unknown tool name, a missing `name`, or non-object `arguments` is a JSON-RPC error `-32602`. Arguments that fail the input schema or the base58 checks, and every RPC failure, are a normal result with `isError: true` and one text block explaining it, so the model can correct the call.

| Code | When |
|---|---|
| -32700 | A line is not valid JSON (`id: null`) |
| -32600 | Not a JSON-RPC 2.0 request object; empty batch; bad `id` |
| -32601 | Unknown method |
| -32602 | Bad params for `initialize` or `tools/call`; unknown tool |
| -32603 | Unexpected internal failure |

## Tools

Common to all tools: commitment `confirmed`; raw token amounts are strings of base units; UI amounts are decimal strings computed with integer math; `time` fields are ISO 8601 from the block time.
### `get_balance`

Native SOL balance of any Solana address (wallet, program, token account...). Returns lamports and SOL. Does not include SPL tokens; use get_token_accounts for those.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `address` | string | yes | Base58 Solana address |

**Output** (`structuredContent`)

| Field | Type | Always present | Notes |
|---|---|---|---|
| `address` | string | yes |  |
| `lamports` | integer | yes |  |
| `sol` | number | yes |  |
| `slot` | integer \| null | yes | Slot the RPC answered at |

### `get_token_accounts`

SPL token holdings of a wallet: every token account it owns under both the Token Program and Token-2022, with mint, raw amount, decimals and UI amount. Zero-balance accounts are hidden unless includeZero is true. Token names are not resolved; pass a mint to get_token_supply_and_authorities for Token-2022 metadata.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `owner` | string | yes | Base58 wallet (owner) address |
| `includeZero` | boolean | no | Also list empty token accounts (default false) |
| `limit` | integer | no | Max accounts to return (default 100). min 1, max 500 |

**Output** (`structuredContent`)

| Field | Type | Always present | Notes |
|---|---|---|---|
| `owner` | string | yes |  |
| `totalAccounts` | integer | yes | Token accounts found, both programs, before filtering |
| `zeroBalanceHidden` | integer | yes |  |
| `returned` | integer | yes |  |
| `truncated` | boolean | yes | True when more matched than limit |
| `accounts` | object[] | yes |  |
| `accounts[].tokenAccount` | string | yes |  |
| `accounts[].mint` | string | yes |  |
| `accounts[].program` | string | yes | one of `spl-token`, `spl-token-2022` |
| `accounts[].amount` | string | yes | Raw integer amount in base units |
| `accounts[].decimals` | integer | yes |  |
| `accounts[].uiAmount` | string | yes | Amount with decimals applied |
| `accounts[].state` | string \| null | yes |  |
| `accounts[].isNative` | boolean | yes | Wrapped SOL account |

### `get_account_info`

What an address is: owner program, lamports, executable flag, data size, and the RPC's parsed view of the data when the owner is a program it can parse (token accounts, mints, stake, vote, lookup tables, program accounts, nonce accounts, sysvars). Raw data of other programs' accounts is never downloaded. exists=false when the account has never been funded or was closed.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `address` | string | yes | Base58 Solana address |

**Output** (`structuredContent`)

| Field | Type | Always present | Notes |
|---|---|---|---|
| `address` | string | yes |  |
| `exists` | boolean | yes |  |
| `slot` | integer \| null | yes |  |
| `lamports` | integer \| null | yes |  |
| `sol` | number \| null | yes |  |
| `owner` | string \| null | yes |  |
| `ownerName` | string \| null | yes |  |
| `executable` | boolean \| null | yes |  |
| `dataSize` | integer \| null | yes | Bytes of account data |
| `parsed` | object \| null | yes |  |
| `parsed.program` | string \| null | yes |  |
| `parsed.type` | string \| null | yes |  |
| `parsed.info` | any | yes | Parsed fields as the RPC returns them |
| `note` | string \| null | yes |  |

### `get_transaction`

Summary of a confirmed transaction from its metadata: success or failure (with the error), fee, fee payer and signers, programs invoked, SOL balance changes per account (the fee payer's change includes the fee) and token balance changes per token account. Old transactions may be unavailable on RPCs that do not keep full history.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `signature` | string | yes | Base58 transaction signature |

**Output** (`structuredContent`)

| Field | Type | Always present | Notes |
|---|---|---|---|
| `signature` | string | yes |  |
| `slot` | integer | yes |  |
| `blockTime` | integer \| null | yes |  |
| `time` | string \| null | yes | ISO 8601 |
| `version` | string \| integer \| null | yes |  |
| `status` | string | yes | one of `success`, `failed` |
| `error` | any | yes | The transaction error when failed, else null |
| `fee` | integer | yes | Lamports |
| `feeSol` | number | yes |  |
| `computeUnitsConsumed` | integer \| null | yes |  |
| `feePayer` | string \| null | yes |  |
| `signers` | string[] | yes |  |
| `programs` | object[] | yes |  |
| `programs[].programId` | string | yes |  |
| `programs[].name` | string \| null | yes |  |
| `programs[].topLevelInstructions` | integer | yes |  |
| `programs[].innerInstructions` | integer | yes |  |
| `solChanges` | object[] | yes |  |
| `solChanges[].account` | string | yes |  |
| `solChanges[].preLamports` | integer | yes |  |
| `solChanges[].postLamports` | integer | yes |  |
| `solChanges[].changeLamports` | integer | yes |  |
| `solChanges[].changeSol` | number | yes |  |
| `tokenChanges` | object[] | yes |  |
| `tokenChanges[].tokenAccount` | string | yes |  |
| `tokenChanges[].owner` | string \| null | yes |  |
| `tokenChanges[].mint` | string | yes |  |
| `tokenChanges[].decimals` | integer | yes |  |
| `tokenChanges[].pre` | string | yes |  |
| `tokenChanges[].post` | string | yes |  |
| `tokenChanges[].change` | string | yes |  |
| `logMessageCount` | integer | yes |  |

### `get_signatures`

Most recent transaction signatures that involve an address, newest first, with slot, time, success/failure and memo. Up to 50 per call; pass before=<signature> to page further back.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `address` | string | yes | Base58 Solana address |
| `limit` | integer | no | How many (default 10, max 50). min 1, max 50 |
| `before` | string | no | Start searching backwards from this signature |

**Output** (`structuredContent`)

| Field | Type | Always present | Notes |
|---|---|---|---|
| `address` | string | yes |  |
| `count` | integer | yes |  |
| `signatures` | object[] | yes |  |
| `signatures[].signature` | string | yes |  |
| `signatures[].slot` | integer | yes |  |
| `signatures[].blockTime` | integer \| null | yes |  |
| `signatures[].time` | string \| null | yes |  |
| `signatures[].status` | string | yes | one of `success`, `failed` |
| `signatures[].error` | any | yes |  |
| `signatures[].memo` | string \| null | yes |  |
| `signatures[].confirmationStatus` | string \| null | yes |  |

### `get_token_supply_and_authorities`

Mint account of an SPL or Token-2022 token: supply, decimals, mint authority and freeze authority (null = revoked), and for Token-2022 the extensions present, with name/symbol/uri from the tokenMetadata extension and risk-relevant ones (permanent delegate, transfer fee, transfer hook, close authority) pulled out. Metaplex metadata for classic SPL tokens is not read.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `mint` | string | yes | Base58 mint address |

**Output** (`structuredContent`)

| Field | Type | Always present | Notes |
|---|---|---|---|
| `mint` | string | yes |  |
| `program` | string | yes | one of `spl-token`, `spl-token-2022` |
| `decimals` | integer | yes |  |
| `supply` | string | yes | Raw integer supply in base units |
| `uiSupply` | string | yes |  |
| `mintAuthority` | string \| null | yes |  |
| `freezeAuthority` | string \| null | yes |  |
| `mintAuthorityRevoked` | boolean | yes |  |
| `freezeAuthorityRevoked` | boolean | yes |  |
| `isInitialized` | boolean | yes |  |
| `extensions` | string[] | yes |  |
| `metadata` | object \| null | yes |  |
| `metadata.name` | string \| null | yes |  |
| `metadata.symbol` | string \| null | yes |  |
| `metadata.uri` | string \| null | yes |  |
| `metadata.updateAuthority` | string \| null | yes |  |
| `permanentDelegate` | string \| null | yes |  |
| `transferFeeBasisPoints` | integer \| null | yes | Basis points in force at the current epoch |
| `transferFeeMaximum` | string \| null | yes | Active fee cap in raw base units, exact decimal integer |
| `transferFeeScheduled` | object \| null | yes | Future fee, or null when there is no scheduled change |
| `transferFeeScheduled.epoch` | integer | yes | Activation epoch |
| `transferFeeScheduled.basisPoints` | integer | yes | Scheduled fee in basis points |
| `transferFeeScheduled.maximum` | string | yes | Scheduled cap in raw base units, exact decimal integer |
| `transferHookProgramId` | string \| null | yes |  |
| `closeAuthority` | string \| null | yes |  |

### `get_largest_token_holders`

The largest token accounts of a mint (getTokenLargestAccounts, at most 20) with their share of supply. These are token accounts, not wallets: one wallet can own several, and pools or bonding curves show up as large accounts. The public mainnet RPC usually refuses this method; set SOLANA_RPC_URL to a provider that serves it.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `mint` | string | yes | Base58 mint address |
| `limit` | integer | no | How many (default 20, max 20). min 1, max 20 |

**Output** (`structuredContent`)

| Field | Type | Always present | Notes |
|---|---|---|---|
| `mint` | string | yes |  |
| `decimals` | integer | yes |  |
| `supply` | string | yes |  |
| `uiSupply` | string | yes |  |
| `accounts` | object[] | yes |  |
| `accounts[].rank` | integer | yes |  |
| `accounts[].tokenAccount` | string | yes |  |
| `accounts[].amount` | string | yes |  |
| `accounts[].uiAmount` | string | yes |  |
| `accounts[].pctOfSupply` | number \| null | yes |  |
| `note` | string | yes |  |

### `get_priority_fees`

Recent prioritization fees (getRecentPrioritizationFees, about the last 150 slots) summarized as min, median, p75, p90 and max in micro-lamports per compute unit. The RPC gives one value per slot: the lowest fee paid by a transaction that write-locked all the given accounts, so these are floors and zeros are common. Pass up to 128 accounts your transaction will write to; with none the sample is network-wide.

**Input**

| Field | Type | Required | Notes |
|---|---|---|---|
| `accounts` | string[] | no | Writable accounts to scope the sample to (optional). max 128 items |

**Output** (`structuredContent`)

| Field | Type | Always present | Notes |
|---|---|---|---|
| `unit` | string | yes |  |
| `accounts` | string[] | yes |  |
| `samples` | integer | yes | Slots sampled |
| `nonZeroSamples` | integer | yes |  |
| `slotFrom` | integer \| null | yes |  |
| `slotTo` | integer \| null | yes |  |
| `min` | integer \| null | yes |  |
| `median` | integer \| null | yes |  |
| `p75` | integer \| null | yes |  |
| `p90` | integer \| null | yes |  |
| `max` | integer \| null | yes |  |
| `method` | string | yes |  |

### `get_slot_and_health`

Where the chain is and whether the RPC is healthy: current slot, block height, epoch and progress through it, the node's solana-core version, and getHealth. Useful as a first call to check the connection.

**Input**

No arguments.

**Output** (`structuredContent`)

| Field | Type | Always present | Notes |
|---|---|---|---|
| `rpc` | string | yes | RPC host (no path or key) |
| `slot` | integer | yes |  |
| `blockHeight` | integer | yes |  |
| `epoch` | integer | yes |  |
| `slotIndex` | integer | yes |  |
| `slotsInEpoch` | integer | yes |  |
| `epochProgressPct` | number | yes |  |
| `transactionCount` | integer \| null | yes |  |
| `solanaCore` | string \| null | yes |  |
| `featureSet` | integer \| null | yes |  |
| `health` | string | yes | one of `ok`, `unhealthy`, `unknown` |
| `healthDetail` | string \| null | yes |  |


## Library

```js
import { createServer, serveStdio, createRpc, TOOLS } from "solana-readonly-mcp";
```

### `createServer(options?)`

| Option | Default | |
|---|---|---|
| `rpcUrl` | `https://api.mainnet-beta.solana.com` | Solana JSON-RPC endpoint |
| `timeoutMs` | `15000` | Per-request timeout |
| `rps` | `8` | Most requests per second this server sends |
| `fetch` | `globalThis.fetch` | Replacement fetch |
| `rpc` | | An object `{ call(method, params, { signal }), host }` to use instead of creating one |

Returns:

- `handleMessage(msg)`: one parsed message or a batch array. Resolves to the response (object or array) or `null` when nothing should be sent back.
- `handleLine(line)`: one line of text. Resolves to the response line (no newline) or `null`.
- `callTool(name, args, { signal }?)`: run a tool directly. Resolves to `{ content, structuredContent, isError? }`. Rejects only for an unknown tool name.
- `protocolVersion`, `initialized`, `clientInfo`, `rpcHost`: state after `initialize`.
- `close()`: abort all in-flight calls.

Before `initialize`, the server behaves as if `2025-06-18` was negotiated, so `callTool` results include `structuredContent`.

### `serveStdio(options?)`

`createServer` options plus `input` (default `process.stdin`), `output` (default `process.stdout`) and `log` (default: write to stderr). Resolves with the server once input ends and every pending response has been written.

### `configFromEnv(env = process.env)`

Returns `{ rpcUrl, timeoutMs, rps }` from `SOLANA_RPC_URL`, `SOLANA_MCP_TIMEOUT_MS` (100 to 300000) and `SOLANA_MCP_RPS` (0.1 to 1000). Throws on a non-http(s) URL or an out-of-range number.

### `createRpc(options?)`

The client the tools use: `{ call(method, params?, { signal }?), host, rpcUrl, timeoutMs }`. `call` rejects with `RpcError` for any method not in `READ_ONLY_METHODS`, before anything is sent. `host` is the URL's host only, safe to print.

### Other exports

| | |
|---|---|
| `TOOLS` | Array of `{ name, title, description, inputSchema, outputSchema, handler }` |
| `READ_ONLY_METHODS` | The RPC methods `createRpc` will send |
| `SUPPORTED_PROTOCOL_VERSIONS`, `LATEST_PROTOCOL_VERSION`, `SERVER_NAME`, `SERVER_VERSION`, `ErrorCode` | Constants |
| `KNOWN_PROGRAMS`, `TOKEN_PROGRAM`, `TOKEN_2022_PROGRAM` | Program ids and the names used in `get_transaction` / `get_account_info` |
| `summarizeTransaction(signature, tx)` | The `get_transaction` summary from a `jsonParsed` `getTransaction` result |
| `assertAddress(v, field?)`, `assertSignature(v, field?)` | Return the value or throw `InvalidInputError` |
| `validateSchema(value, schema)` | The JSON Schema subset validator; returns a list of problems |
| `formatUnits(bigint, decimals)`, `percentile(sorted, p)`, `b58decode(text)`, `createRateLimiter(rps)`, `redactUrl(url)` | Helpers |

## Errors

| Class | Thrown by | Fields |
|---|---|---|
| `InvalidInputError` | argument checks | `message` |
| `RpcError` | any RPC failure, including a JSON-RPC error from the node | `method`, `code` (JSON-RPC code), `status` (HTTP), `data` |
| `RpcHttpError` | non-2xx HTTP status without a JSON-RPC error body | as `RpcError` |
| `RpcTimeoutError` | no answer within `timeoutMs` | as `RpcError` |

Inside the MCP server these become `isError: true` results: `Invalid input: ...`, `Invalid arguments for <tool>: ...`, or `RPC error: ...`. Error messages name the RPC host, never the full URL.