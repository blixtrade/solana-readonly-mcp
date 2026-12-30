// Type declarations for solana-readonly-mcp. The runtime is plain ESM JavaScript in src/.

export type JsonRpcId = string | number;

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcSuccess<T = unknown> { jsonrpc: "2.0"; id: JsonRpcId; result: T }
export interface JsonRpcFailure { jsonrpc: "2.0"; id: JsonRpcId | null; error: { code: number; message: string; data?: unknown } }
export type JsonRpcResponse<T = unknown> = JsonRpcSuccess<T> | JsonRpcFailure;

export interface TextContent { type: "text"; text: string }

/** What tools/call returns. structuredContent is present when the negotiated protocol is 2025-06-18. */
export interface ToolResult<T = Record<string, unknown>> {
  content: TextContent[];
  structuredContent?: T;
  isError?: boolean;
}

export interface ToolAnnotations { title?: string; readOnlyHint: true; openWorldHint: true }

export interface ToolDefinition {
  name: ToolName;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  handler(args: Record<string, unknown>, ctx: { rpc: Rpc; signal?: AbortSignal }): Promise<Record<string, unknown>>;
}

export type ToolName =
  | "get_balance"
  | "get_token_accounts"
  | "get_account_info"
  | "get_transaction"
  | "get_signatures"
  | "get_token_supply_and_authorities"
  | "get_largest_token_holders"
  | "get_priority_fees"
  | "get_slot_and_health";

export interface RpcOptions {
  /** Solana JSON-RPC endpoint. Default https://api.mainnet-beta.solana.com */
  rpcUrl?: string;
  /** Per-request timeout in ms. Default 15000. */
  timeoutMs?: number;
  /** Max requests per second this process sends. Default 8. */
  rps?: number;
  /** Replacement fetch (tests, proxies). */
  fetch?: typeof fetch;
}

export interface Rpc {
  /** Sends one JSON-RPC call. Rejects for any method not in READ_ONLY_METHODS. */
  call<T = any>(method: string, params?: unknown[], opts?: { signal?: AbortSignal; preserveMaximumFee?: boolean }): Promise<T>;
  /** Host part of the RPC URL, safe to print. */
  host: string;
  rpcUrl: string;
  timeoutMs: number;
}

export interface ServerOptions extends RpcOptions {
  /** Use this RPC client instead of creating one from the options. */
  rpc?: Pick<Rpc, "call" | "host">;
}

export interface TokenSupplyAndAuthoritiesResult {
  mint: string;
  program: "spl-token" | "spl-token-2022";
  decimals: number;
  supply: string;
  uiSupply: string;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  mintAuthorityRevoked: boolean;
  freezeAuthorityRevoked: boolean;
  isInitialized: boolean;
  extensions: string[];
  metadata: { name: string | null; symbol: string | null; uri: string | null; updateAuthority: string | null } | null;
  permanentDelegate: string | null;
  transferFeeBasisPoints: number | null;
  /** Active fee cap in raw base units. */
  transferFeeMaximum: string | null;
  transferFeeScheduled: { epoch: number; basisPoints: number; maximum: string } | null;
  transferHookProgramId: string | null;
  closeAuthority: string | null;
}

export interface McpServer {
  /** Handle one parsed message or a batch. Resolves to the response, or null when nothing should be sent. */
  handleMessage(msg: unknown): Promise<JsonRpcResponse | JsonRpcResponse[] | null>;
  /** Handle one line of newline-delimited JSON. Resolves to the line to write back, or null. */
  handleLine(line: string): Promise<string | null>;
  /** Run a tool directly. Bad arguments and RPC failures resolve with isError: true; an unknown name rejects. */
  callTool(name: "get_token_supply_and_authorities", args: { mint: string }, opts?: { signal?: AbortSignal }): Promise<ToolResult<TokenSupplyAndAuthoritiesResult>>;
  callTool(name: ToolName | string, args?: Record<string, unknown>, opts?: { signal?: AbortSignal }): Promise<ToolResult>;
  readonly protocolVersion: string | null;
  readonly initialized: boolean;
  readonly clientInfo: Record<string, unknown> | null;
  readonly rpcHost: string;
  /** Abort every in-flight tool call. */
  close(): void;
}

export function createServer(options?: ServerOptions): McpServer;

export interface StdioOptions extends ServerOptions {
  input?: { on(event: "data" | "end", listener: (chunk?: any) => void): unknown; setEncoding?(encoding: string): unknown };  // e.g. process.stdin
  output?: { write(chunk: string): unknown };  // e.g. process.stdout
  log?: (line: string) => void;
}
/** Serve MCP over newline-delimited stdio until input ends. */
export function serveStdio(options?: StdioOptions): Promise<McpServer>;
/** Read SOLANA_RPC_URL, SOLANA_MCP_TIMEOUT_MS and SOLANA_MCP_RPS. Throws on invalid values. */
export function configFromEnv(env?: Record<string, string | undefined>): { rpcUrl: string; timeoutMs: number; rps: number };

export function createRpc(options?: RpcOptions): Rpc;
export function createRateLimiter(rps: number): (signal?: AbortSignal) => Promise<void>;
export function redactUrl(url: string): string;

export const SERVER_NAME: "solana-readonly-mcp";
export const SERVER_VERSION: string;
export const SUPPORTED_PROTOCOL_VERSIONS: readonly ["2025-06-18", "2025-03-26", "2024-11-05"];
export const LATEST_PROTOCOL_VERSION: "2025-06-18";
export const ErrorCode: Readonly<{ ParseError: -32700; InvalidRequest: -32600; MethodNotFound: -32601; InvalidParams: -32602; InternalError: -32603 }>;
export const READ_ONLY_METHODS: readonly string[];
export const DEFAULT_RPC_URL: string;
export const DEFAULT_TIMEOUT_MS: number;
export const DEFAULT_RPS: number;
export const TOOLS: ToolDefinition[];
export const KNOWN_PROGRAMS: Readonly<Record<string, string>>;
export const TOKEN_PROGRAM: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export class RpcError extends Error {
  method?: string;
  /** JSON-RPC error code when the node sent one. */
  code?: number;
  /** HTTP status when known. */
  status?: number;
  data?: unknown;
}
export class RpcHttpError extends RpcError {}
export class RpcTimeoutError extends RpcError {}
export class InvalidInputError extends Error {}

export function assertAddress(value: unknown, field?: string): string;
export function assertSignature(value: unknown, field?: string): string;
export function b58decode(text: string): Uint8Array | null;
/** Validate against the JSON Schema subset the tools use. Returns problems; empty means valid. */
export function validateSchema(value: unknown, schema: Record<string, unknown>, path?: string): string[];
export function formatUnits(amount: bigint, decimals: number): string;
export function percentile(sortedAscending: number[], p: number): number | null;

export interface TransactionSummary {
  signature: string;
  slot: number;
  blockTime: number | null;
  time: string | null;
  version: string | number | null;
  status: "success" | "failed";
  error: unknown;
  fee: number;
  feeSol: number;
  computeUnitsConsumed: number | null;
  feePayer: string | null;
  signers: string[];
  programs: { programId: string; name: string | null; topLevelInstructions: number; innerInstructions: number }[];
  solChanges: { account: string; preLamports: number; postLamports: number; changeLamports: number; changeSol: number }[];
  tokenChanges: { tokenAccount: string; owner: string | null; mint: string; decimals: number; pre: string; post: string; change: string }[];
  logMessageCount: number;
}
/** Summarize a jsonParsed getTransaction result. */
export function summarizeTransaction(signature: string, tx: any): TransactionSummary;
