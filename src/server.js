// The Model Context Protocol layer: JSON-RPC 2.0 messages in, JSON-RPC 2.0 messages out. Transport-agnostic;
// stdio.js feeds it newline-delimited lines.
import { TOOLS, ANNOTATIONS } from "./tools.js";
import { createRpc, RpcError } from "./rpc.js";
import { validateSchema, InvalidInputError } from "./validate.js";

export const SERVER_NAME = "solana-readonly-mcp";
export const SERVER_VERSION = "1.0.0";
/** Newest first. The first entry is offered when a client asks for a version we do not speak. */
export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze(["2025-06-18", "2025-03-26", "2024-11-05"]);
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

export const ErrorCode = Object.freeze({
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
});

const INSTRUCTIONS =
  "Read-only Solana tools over JSON-RPC. This server holds no private keys and cannot sign, simulate or send " +
  "transactions; it only reads chain state through the configured RPC. Amounts are given both raw (base units, as " +
  "strings) and with decimals applied. Start with get_slot_and_health to check the connection.";

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const validId = (id) => typeof id === "string" || (typeof id === "number" && Number.isFinite(id));
const ok = (id, result) => ({ jsonrpc: "2.0", id, result });
const fail = (id, code, message, data) => ({ jsonrpc: "2.0", id, error: data === undefined ? { code, message } : { code, message, data } });

/**
 * Create an MCP server instance. It holds the negotiated protocol version and the in-flight requests.
 * @param {{ rpcUrl?: string, timeoutMs?: number, rps?: number, fetch?: typeof fetch, rpc?: { call: Function, host: string } }} [options]
 */
export function createServer(options = {}) {
  const rpc = options.rpc || createRpc(options);
  const tools = new Map(TOOLS.map((t) => [t.name, t]));
  const inFlight = new Map(); // request id -> AbortController
  const state = { protocolVersion: null, initialized: false, clientInfo: null };

  const negotiated = () => state.protocolVersion || LATEST_PROTOCOL_VERSION;
  const atLeast = (v) => negotiated() >= v; // ISO dates compare as strings

  function describeTool(t) {
    const d = { name: t.name, description: t.description, inputSchema: t.inputSchema };
    if (atLeast("2025-06-18")) { d.title = t.title; d.outputSchema = t.outputSchema; }
    if (atLeast("2025-03-26")) d.annotations = atLeast("2025-06-18") ? { title: t.title, ...ANNOTATIONS } : { ...ANNOTATIONS };
    return d;
  }

  function toolError(message) {
    return { content: [{ type: "text", text: message }], isError: true };
  }

  /**
   * Run one tool. Argument problems and RPC failures come back as a result with isError: true, so the model can
   * read them and correct itself. Unknown tool names are a protocol error (thrown as InvalidParams).
   */
  async function callTool(name, args = {}, { signal } = {}) {
    const tool = tools.get(name);
    if (!tool) {
      const e = new Error(`Unknown tool: ${name}. Available: ${[...tools.keys()].join(", ")}`);
      e.code = ErrorCode.InvalidParams;
      throw e;
    }
    const problems = validateSchema(args, tool.inputSchema, "arguments");
    if (problems.length) return toolError(`Invalid arguments for ${name}: ${problems.join("; ")}`);
    let result;
    try {
      result = await tool.handler(args, { rpc, signal });
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err instanceof InvalidInputError) return toolError(`Invalid input: ${err.message}`);
      if (err instanceof RpcError) return toolError(`RPC error: ${err.message}`);
      return toolError(`Internal error in ${name}: ${err?.message || String(err)}`);
    }
    const out = { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    if (atLeast("2025-06-18")) out.structuredContent = result;
    return out;
  }

  async function handleRequest(msg) {
    const { id, method } = msg;
    const params = msg.params === undefined ? {} : msg.params;
    if (!isObject(params)) return fail(id, ErrorCode.InvalidParams, "params must be an object");

    switch (method) {
      case "initialize": {
        if (typeof params.protocolVersion !== "string") return fail(id, ErrorCode.InvalidParams, "initialize: params.protocolVersion (string) is required");
        state.protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : LATEST_PROTOCOL_VERSION;
        state.clientInfo = isObject(params.clientInfo) ? params.clientInfo : null;
        const serverInfo = { name: SERVER_NAME, version: SERVER_VERSION };
        if (atLeast("2025-06-18")) serverInfo.title = "Solana (read-only)";
        return ok(id, {
          protocolVersion: state.protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo,
          instructions: INSTRUCTIONS,
        });
      }
      case "ping":
        return ok(id, {});
      case "tools/list":
        return ok(id, { tools: TOOLS.map(describeTool) });
      case "tools/call": {
        if (typeof params.name !== "string") return fail(id, ErrorCode.InvalidParams, "tools/call: params.name (string) is required");
        if (params.arguments !== undefined && !isObject(params.arguments)) return fail(id, ErrorCode.InvalidParams, "tools/call: params.arguments must be an object");
        const ac = new AbortController();
        inFlight.set(id, ac);
        try {
          return ok(id, await callTool(params.name, params.arguments ?? {}, { signal: ac.signal }));
        } catch (err) {
          if (ac.signal.aborted) return null; // cancelled: the spec says send nothing
          if (err.code === ErrorCode.InvalidParams) return fail(id, ErrorCode.InvalidParams, err.message);
          return fail(id, ErrorCode.InternalError, err?.message || "internal error");
        } finally {
          inFlight.delete(id);
        }
      }
      default:
        return fail(id, ErrorCode.MethodNotFound, `Method not found: ${method}`);
    }
  }

  function handleNotification(msg) {
    if (msg.method === "notifications/initialized") state.initialized = true;
    else if (msg.method === "notifications/cancelled") {
      const target = isObject(msg.params) ? msg.params.requestId : undefined;
      inFlight.get(target)?.abort(new Error(isObject(msg.params) && msg.params.reason ? String(msg.params.reason) : "cancelled"));
    }
    // Other notifications are ignored, as JSON-RPC requires.
  }

  /**
   * Handle one parsed JSON-RPC message (or a batch array). Resolves to the response object/array, or null when
   * nothing should be sent back (notifications, responses, cancelled requests).
   */
  async function handleMessage(msg) {
    if (Array.isArray(msg)) {
      if (msg.length === 0) return fail(null, ErrorCode.InvalidRequest, "Invalid Request: empty batch");
      const out = (await Promise.all(msg.map(handleSingle))).filter(Boolean);
      return out.length ? out : null;
    }
    return handleSingle(msg);
  }

  async function handleSingle(msg) {
    if (!isObject(msg)) return fail(null, ErrorCode.InvalidRequest, "Invalid Request: expected a JSON object");
    const hasId = "id" in msg;
    const id = hasId && validId(msg.id) ? msg.id : null;
    if (msg.jsonrpc !== "2.0") return fail(id, ErrorCode.InvalidRequest, 'Invalid Request: jsonrpc must be "2.0"');
    if (typeof msg.method !== "string") {
      if (hasId && ("result" in msg || "error" in msg)) return null; // a response; we never send requests, so ignore
      return fail(id, ErrorCode.InvalidRequest, "Invalid Request: method must be a string");
    }
    if (!hasId) { handleNotification(msg); return null; }
    if (!validId(msg.id)) return fail(null, ErrorCode.InvalidRequest, "Invalid Request: id must be a string or a number");
    try {
      return await handleRequest(msg);
    } catch (err) {
      return fail(id, ErrorCode.InternalError, err?.message || "internal error");
    }
  }

  /**
   * Handle one line of newline-delimited JSON. Resolves to the line to write back (no trailing newline), or null.
   * @param {string} line
   */
  async function handleLine(line) {
    const text = line.trim();
    if (!text) return null;
    let msg;
    try { msg = JSON.parse(text); } catch { return JSON.stringify(fail(null, ErrorCode.ParseError, "Parse error: not valid JSON")); }
    const res = await handleMessage(msg);
    return res ? JSON.stringify(res) : null;
  }

  return {
    handleMessage, handleLine, callTool,
    get protocolVersion() { return state.protocolVersion; },
    get initialized() { return state.initialized; },
    get clientInfo() { return state.clientInfo; },
    rpcHost: rpc.host,
    /** Abort every in-flight tool call. */
    close() { for (const ac of inFlight.values()) ac.abort(new Error("server closed")); inFlight.clear(); },
  };
}
