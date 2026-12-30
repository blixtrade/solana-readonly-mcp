# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `server.json` for the official MCP Registry (schema 2025-12-11) and `mcpName` in `package.json`; a test keeps both in step with the package version.
- GitHub Pages site in `docs/` (https://blixvip.github.io/solana-readonly-mcp/) with setup guides for Claude, Cursor, VS Code and Windsurf.

### Fixed

- Report the active Token-2022 transfer fee for the current epoch, the exact raw maximum fee, and any scheduled change (#18).

## [1.0.2] - 2026-11-17

### Added

- `manifest.json` and a `.mcpb` bundle on each release: one-click install in Claude Desktop and other MCPB hosts.
- `Dockerfile` (stdio): `docker run -i --rm -e SOLANA_RPC_URL=... solana-readonly-mcp`.
- Publish workflow for the official MCP Registry (GitHub OIDC, run by hand per release).

## [1.0.1] - 2026-11-17

### Fixed

- RPC timeouts now always fire. `AbortSignal.timeout()` runs on an unref'd timer, so when nothing else held the event loop open (a custom `fetch`, a stalled request) Node could exit before the timeout fired, leaving `rpc.call` unsettled instead of rejecting with `RpcTimeoutError`. The timeout now uses a ref'd timer that is cleared when the call finishes. Seen on Node 20 and 22.

### Changed

- CI runs every Node version in the matrix to completion (`fail-fast: false`).

## [1.0.0] - 2026-11-17

### Added

- Read-only MCP server over stdio, with no dependencies: JSON-RPC 2.0 over newline-delimited stdin/stdout, `initialize` with protocol version negotiation (`2025-06-18`, `2025-03-26`, `2024-11-05`), `ping`, `tools/list`, `tools/call`, `notifications/initialized`, `notifications/cancelled`, batches, standard error codes.
- Nine tools: `get_balance`, `get_token_accounts`, `get_account_info`, `get_transaction`, `get_signatures`, `get_token_supply_and_authorities`, `get_largest_token_holders`, `get_priority_fees`, `get_slot_and_health`. Each has an input schema; on `2025-06-18`, an output schema and `structuredContent`.
- RPC client that only sends methods on a read-only allowlist, with a per-process rate limit (default 8 requests/s), a timeout on every request, and errors that name the RPC host but never print the full URL.
- Configuration through `SOLANA_RPC_URL`, `SOLANA_MCP_TIMEOUT_MS` and `SOLANA_MCP_RPS`.
- Library API (`createServer`, `serveStdio`, `createRpc`, `TOOLS`, ...) with TypeScript declarations.
- Offline test suite that drives the server as a child process against a mock RPC serving fixtures captured from mainnet; live smoke script `examples/smoke.js`.

[1.0.1]: https://github.com/blixvip/solana-readonly-mcp/releases/tag/v1.0.1
[1.0.0]: https://github.com/blixvip/solana-readonly-mcp/releases/tag/v1.0.0
