// The nine read-only tools: definitions (name, title, description, input and output JSON Schemas, annotations)
// and their handlers. Handlers receive validated arguments and { rpc, signal }, and return a plain object that
// matches the tool's outputSchema. They throw InvalidInputError or RpcError on failure.
import { assertAddress, assertSignature, InvalidInputError } from "./validate.js";
import { RpcError } from "./rpc.js";

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";

/** Names for common program ids. Anything else is reported by id (or by the RPC's parser name when it has one). */
export const KNOWN_PROGRAMS = Object.freeze({
  [SYSTEM_PROGRAM]: "System Program",
  [TOKEN_PROGRAM]: "Token Program",
  [TOKEN_2022_PROGRAM]: "Token-2022 Program",
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: "Associated Token Account Program",
  ComputeBudget111111111111111111111111111111: "Compute Budget Program",
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr: "Memo Program",
  Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo: "Memo Program (v1)",
  Stake11111111111111111111111111111111111111: "Stake Program",
  Vote111111111111111111111111111111111111111: "Vote Program",
  AddressLookupTab1e1111111111111111111111111: "Address Lookup Table Program",
  BPFLoaderUpgradeab1e11111111111111111111111: "BPF Upgradeable Loader",
  Config1111111111111111111111111111111111111: "Config Program",
  Sysvar1111111111111111111111111111111111111: "Sysvar",
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: "Jupiter Aggregator v6",
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P": "pump.fun",
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: "PumpSwap AMM",
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": "Raydium AMM v4",
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: "Raydium CLMM",
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: "Raydium CPMM",
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: "Orca Whirlpools",
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: "Meteora DLMM",
});

// Owners whose accounts the RPC can render as jsonParsed. Others come back as raw bytes, which we never download.
const PARSEABLE_OWNERS = new Set([
  SYSTEM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM,
  "Stake11111111111111111111111111111111111111", "Vote111111111111111111111111111111111111111",
  "AddressLookupTab1e1111111111111111111111111", "BPFLoaderUpgradeab1e11111111111111111111111",
  "Config1111111111111111111111111111111111111", "Sysvar1111111111111111111111111111111111111",
]);
const MAX_PARSED_BYTES = 64 * 1024;
const COMMITMENT = "confirmed";
const LAMPORTS_PER_SOL = 1e9;

// ---------- small helpers ----------

const toSol = (lamports) => lamports / LAMPORTS_PER_SOL;
const isoTime = (unix) => (typeof unix === "number" ? new Date(unix * 1000).toISOString() : null);
const programName = (id) => KNOWN_PROGRAMS[id] ?? null;

/** Format an integer amount of base units with `decimals` places: (1500000n, 6) -> "1.5". */
export function formatUnits(amount, decimals) {
  const neg = amount < 0n;
  const abs = neg ? -amount : amount;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  let frac = decimals > 0 ? (abs % base).toString().padStart(decimals, "0").replace(/0+$/, "") : "";
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}

/** Nearest-rank percentile of an ascending-sorted array, p in (0, 100]. */
export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(rank, sorted.length) - 1];
}

/**
 * Account metadata without downloading the data, then jsonParsed data only when the owner is one the RPC can
 * parse and the account is small. Returns null when the account does not exist.
 */
async function fetchAccount(rpc, address, signal, preserveMaximumFee = false) {
  const head = await rpc.call("getAccountInfo", [address, { encoding: "base64", dataSlice: { offset: 0, length: 0 }, commitment: COMMITMENT }], { signal });
  const v = head?.value;
  if (!v) return { slot: head?.context?.slot ?? null, account: null };
  const space = typeof v.space === "number" ? v.space : null;
  let parsed = null;
  let parseNote = null;
  if (space && PARSEABLE_OWNERS.has(v.owner)) {
    if (space > MAX_PARSED_BYTES) parseNote = `data is ${space} bytes; not parsed (limit ${MAX_PARSED_BYTES})`;
    else {
      const full = await rpc.call("getAccountInfo", [address, { encoding: "jsonParsed", commitment: COMMITMENT }], { signal, ...(preserveMaximumFee ? { preserveMaximumFee: true } : {}) });
      const d = full?.value?.data;
      if (d && !Array.isArray(d) && d.parsed) parsed = { program: d.program ?? null, type: d.parsed.type ?? null, info: d.parsed.info ?? null };
      else parseNote = "the RPC returned no parsed form for this account";
    }
  } else if (space) parseNote = "owner program's data layout is not parsed by the RPC; raw data not downloaded";
  return { slot: head?.context?.slot ?? null, account: { ...v, space }, parsed, parseNote };
}

// ---------- schema building blocks ----------

const str = (description) => (description ? { type: "string", description } : { type: "string" });
const int = (description) => (description ? { type: "integer", description } : { type: "integer" });
const num = (description) => (description ? { type: "number", description } : { type: "number" });
const bool = (description) => (description ? { type: "boolean", description } : { type: "boolean" });
const nullable = (s) => ({ ...s, type: [...[s.type].flat(), "null"] });
const obj = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required });
const arr = (items) => ({ type: "array", items });
const anyJson = (description) => ({ description }); // no type: any JSON value

const B58_ADDRESS = "^[1-9A-HJ-NP-Za-km-z]{32,44}$";
const B58_SIGNATURE = "^[1-9A-HJ-NP-Za-km-z]{64,90}$";
const addressArg = (description) => ({ type: "string", description, pattern: B58_ADDRESS });
const input = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });

/** MCP tool annotations shared by every tool: nothing here changes state; all of it talks to an outside network. */
export const ANNOTATIONS = Object.freeze({ readOnlyHint: true, openWorldHint: true });

// ---------- tools ----------

/** @type {Array<{ name: string, title: string, description: string, inputSchema: object, outputSchema: object, handler: Function }>} */
export const TOOLS = [
  {
    name: "get_balance",
    title: "SOL balance",
    description: "Native SOL balance of any Solana address (wallet, program, token account...). Returns lamports and SOL. Does not include SPL tokens; use get_token_accounts for those.",
    inputSchema: input({ address: addressArg("Base58 Solana address") }, ["address"]),
    outputSchema: obj({ address: str(), lamports: int(), sol: num(), slot: nullable(int("Slot the RPC answered at")) }),
    async handler({ address }, { rpc, signal }) {
      assertAddress(address, "address");
      const r = await rpc.call("getBalance", [address, { commitment: COMMITMENT }], { signal });
      return { address, lamports: r.value, sol: toSol(r.value), slot: r.context?.slot ?? null };
    },
  },
  {
    name: "get_token_accounts",
    title: "Token accounts of a wallet",
    description: "SPL token holdings of a wallet: every token account it owns under both the Token Program and Token-2022, with mint, raw amount, decimals and UI amount. Zero-balance accounts are hidden unless includeZero is true. Token names are not resolved; pass a mint to get_token_supply_and_authorities for Token-2022 metadata.",
    inputSchema: input({
      owner: addressArg("Base58 wallet (owner) address"),
      includeZero: { type: "boolean", description: "Also list empty token accounts (default false)" },
      limit: { type: "integer", minimum: 1, maximum: 500, description: "Max accounts to return (default 100)" },
    }, ["owner"]),
    outputSchema: obj({
      owner: str(),
      totalAccounts: int("Token accounts found, both programs, before filtering"),
      zeroBalanceHidden: int(),
      returned: int(),
      truncated: bool("True when more matched than limit"),
      accounts: arr(obj({
        tokenAccount: str(), mint: str(), program: { type: "string", enum: ["spl-token", "spl-token-2022"] },
        amount: str("Raw integer amount in base units"), decimals: int(), uiAmount: str("Amount with decimals applied"),
        state: nullable(str()), isNative: bool("Wrapped SOL account"),
      })),
    }),
    async handler({ owner, includeZero = false, limit = 100 }, { rpc, signal }) {
      assertAddress(owner, "owner");
      const accounts = [];
      for (const [programId, program] of [[TOKEN_PROGRAM, "spl-token"], [TOKEN_2022_PROGRAM, "spl-token-2022"]]) {
        const r = await rpc.call("getTokenAccountsByOwner", [owner, { programId }, { encoding: "jsonParsed", commitment: COMMITMENT }], { signal });
        for (const { pubkey, account } of r.value || []) {
          const info = account?.data?.parsed?.info;
          if (!info?.tokenAmount) continue;
          accounts.push({
            tokenAccount: pubkey, mint: info.mint, program,
            amount: info.tokenAmount.amount, decimals: info.tokenAmount.decimals,
            uiAmount: info.tokenAmount.uiAmountString ?? formatUnits(BigInt(info.tokenAmount.amount), info.tokenAmount.decimals),
            state: info.state ?? null, isNative: Boolean(info.isNative),
          });
        }
      }
      const shown = includeZero ? accounts : accounts.filter((a) => a.amount !== "0");
      return {
        owner, totalAccounts: accounts.length, zeroBalanceHidden: accounts.length - shown.length,
        returned: Math.min(shown.length, limit), truncated: shown.length > limit, accounts: shown.slice(0, limit),
      };
    },
  },
  {
    name: "get_account_info",
    title: "Account info",
    description: "What an address is: owner program, lamports, executable flag, data size, and the RPC's parsed view of the data when the owner is a program it can parse (token accounts, mints, stake, vote, lookup tables, program accounts, nonce accounts, sysvars). Raw data of other programs' accounts is never downloaded. exists=false when the account has never been funded or was closed.",
    inputSchema: input({ address: addressArg("Base58 Solana address") }, ["address"]),
    outputSchema: obj({
      address: str(), exists: bool(), slot: nullable(int()),
      lamports: nullable(int()), sol: nullable(num()), owner: nullable(str()), ownerName: nullable(str()),
      executable: nullable(bool()), dataSize: nullable(int("Bytes of account data")),
      parsed: nullable({ type: "object", properties: { program: nullable(str()), type: nullable(str()), info: anyJson("Parsed fields as the RPC returns them") }, required: ["program", "type", "info"] }),
      note: nullable(str()),
    }),
    async handler({ address }, { rpc, signal }) {
      assertAddress(address, "address");
      const { slot, account, parsed, parseNote } = await fetchAccount(rpc, address, signal);
      if (!account) return { address, exists: false, slot, lamports: null, sol: null, owner: null, ownerName: null, executable: null, dataSize: null, parsed: null, note: "No account at this address (never funded, or closed)." };
      return {
        address, exists: true, slot, lamports: account.lamports, sol: toSol(account.lamports), owner: account.owner,
        ownerName: programName(account.owner), executable: Boolean(account.executable), dataSize: account.space,
        parsed: parsed ?? null, note: parseNote ?? null,
      };
    },
  },
  {
    name: "get_transaction",
    title: "Transaction summary",
    description: "Summary of a confirmed transaction from its metadata: success or failure (with the error), fee, fee payer and signers, programs invoked, SOL balance changes per account (the fee payer's change includes the fee) and token balance changes per token account. Old transactions may be unavailable on RPCs that do not keep full history.",
    inputSchema: input({ signature: { type: "string", description: "Base58 transaction signature", pattern: B58_SIGNATURE } }, ["signature"]),
    outputSchema: obj({
      signature: str(), slot: int(), blockTime: nullable(int()), time: nullable(str("ISO 8601")), version: nullable({ type: ["string", "integer"] }),
      status: { type: "string", enum: ["success", "failed"] }, error: anyJson("The transaction error when failed, else null"),
      fee: int("Lamports"), feeSol: num(), computeUnitsConsumed: nullable(int()),
      feePayer: nullable(str()), signers: arr(str()),
      programs: arr(obj({ programId: str(), name: nullable(str()), topLevelInstructions: int(), innerInstructions: int() })),
      solChanges: arr(obj({ account: str(), preLamports: int(), postLamports: int(), changeLamports: int(), changeSol: num() })),
      tokenChanges: arr(obj({ tokenAccount: str(), owner: nullable(str()), mint: str(), decimals: int(), pre: str(), post: str(), change: str() })),
      logMessageCount: int(),
    }),
    async handler({ signature }, { rpc, signal }) {
      assertSignature(signature, "signature");
      const tx = await getTransactionAnyVersion(rpc, signature, signal);
      if (!tx) throw new RpcError(`Transaction not found: ${signature}. It may not be confirmed yet, may have been dropped, or may be older than this RPC's history.`, { method: "getTransaction" });
      return summarizeTransaction(signature, tx);
    },
  },
  {
    name: "get_signatures",
    title: "Recent signatures for an address",
    description: "Most recent transaction signatures that involve an address, newest first, with slot, time, success/failure and memo. Up to 50 per call; pass before=<signature> to page further back.",
    inputSchema: input({
      address: addressArg("Base58 Solana address"),
      limit: { type: "integer", minimum: 1, maximum: 50, description: "How many (default 10, max 50)" },
      before: { type: "string", pattern: B58_SIGNATURE, description: "Start searching backwards from this signature" },
    }, ["address"]),
    outputSchema: obj({
      address: str(), count: int(),
      signatures: arr(obj({ signature: str(), slot: int(), blockTime: nullable(int()), time: nullable(str()), status: { type: "string", enum: ["success", "failed"] }, error: anyJson(), memo: nullable(str()), confirmationStatus: nullable(str()) })),
    }),
    async handler({ address, limit = 10, before }, { rpc, signal }) {
      assertAddress(address, "address");
      if (before !== undefined) assertSignature(before, "before");
      const opts = { limit, commitment: COMMITMENT };
      if (before) opts.before = before;
      const r = await rpc.call("getSignaturesForAddress", [address, opts], { signal });
      const signatures = (r || []).map((s) => ({
        signature: s.signature, slot: s.slot, blockTime: s.blockTime ?? null, time: isoTime(s.blockTime),
        status: s.err ? "failed" : "success", error: s.err ?? null, memo: s.memo ?? null, confirmationStatus: s.confirmationStatus ?? null,
      }));
      return { address, count: signatures.length, signatures };
    },
  },
  {
    name: "get_token_supply_and_authorities",
    title: "Token mint: supply and authorities",
    description: "Mint account of an SPL or Token-2022 token: supply, decimals, mint authority and freeze authority (null = revoked), and for Token-2022 the extensions present, with name/symbol/uri from the tokenMetadata extension and risk-relevant ones (permanent delegate, transfer fee, transfer hook, close authority) pulled out. Metaplex metadata for classic SPL tokens is not read.",
    inputSchema: input({ mint: addressArg("Base58 mint address") }, ["mint"]),
    outputSchema: obj({
      mint: str(), program: { type: "string", enum: ["spl-token", "spl-token-2022"] }, decimals: int(),
      supply: str("Raw integer supply in base units"), uiSupply: str(),
      mintAuthority: nullable(str()), freezeAuthority: nullable(str()),
      mintAuthorityRevoked: bool(), freezeAuthorityRevoked: bool(), isInitialized: bool(),
      extensions: arr(str()),
      metadata: nullable(obj({ name: nullable(str()), symbol: nullable(str()), uri: nullable(str()), updateAuthority: nullable(str()) })),
      permanentDelegate: nullable(str()), transferFeeBasisPoints: nullable(int()),
      transferFeeMaximum: nullable(str("Raw maximum fee in base units")),
      transferFeeScheduled: nullable(obj({ epoch: int(), basisPoints: int(), maximum: str("Raw maximum fee in base units") })),
      transferHookProgramId: nullable(str()), closeAuthority: nullable(str()),
    }),
    async handler({ mint }, { rpc, signal }) {
      assertAddress(mint, "mint");
      const { account, parsed } = await fetchAccount(rpc, mint, signal, true);
      if (!account) throw new InvalidInputError(`mint: no account exists at ${mint}`);
      if (account.owner !== TOKEN_PROGRAM && account.owner !== TOKEN_2022_PROGRAM) throw new InvalidInputError(`mint: ${mint} is owned by ${programName(account.owner) ?? account.owner}, not a token program, so it is not a mint`);
      if (!parsed || parsed.type !== "mint") throw new InvalidInputError(`mint: ${mint} is a token-program account of type "${parsed?.type ?? "unknown"}", not a mint${parsed?.type === "account" ? ` (its mint is ${parsed.info?.mint})` : ""}`);
      const i = parsed.info;
      const ext = Array.isArray(i.extensions) ? i.extensions : [];
      const find = (name) => ext.find((e) => e.extension === name)?.state ?? null;
      const md = find("tokenMetadata");
      const fee = find("transferFeeConfig");
      let currentFee = null;
      let scheduledFee = null;
      if (fee) {
        const { epoch: currentEpoch } = await rpc.call("getEpochInfo", [{ commitment: COMMITMENT }], { signal });
        const newer = fee.newerTransferFee;
        const older = fee.olderTransferFee;
        if (!Number.isSafeInteger(currentEpoch) || !Number.isSafeInteger(newer?.epoch) || !older) {
          throw new RpcError("Invalid transfer fee epoch information", { method: "getEpochInfo" });
        }
        const feeInfo = (value) => {
          const maximum = value.maximumFee;
          if (!(typeof maximum === "string" && /^\d+$/.test(maximum)) && !(Number.isSafeInteger(maximum) && maximum >= 0)) {
            throw new RpcError("Invalid or imprecise transfer fee maximum", { method: "getAccountInfo" });
          }
          return { epoch: value.epoch, basisPoints: value.transferFeeBasisPoints, maximum: String(maximum) };
        };
        const active = currentEpoch >= newer.epoch;
        currentFee = feeInfo(active ? newer : older);
        if (!active) scheduledFee = feeInfo(newer);
      }
      return {
        mint, program: account.owner === TOKEN_PROGRAM ? "spl-token" : "spl-token-2022", decimals: i.decimals,
        supply: String(i.supply), uiSupply: formatUnits(BigInt(i.supply), i.decimals),
        mintAuthority: i.mintAuthority ?? null, freezeAuthority: i.freezeAuthority ?? null,
        mintAuthorityRevoked: !i.mintAuthority, freezeAuthorityRevoked: !i.freezeAuthority, isInitialized: Boolean(i.isInitialized),
        extensions: ext.map((e) => e.extension),
        metadata: md ? { name: md.name ?? null, symbol: md.symbol ?? null, uri: md.uri ?? null, updateAuthority: md.updateAuthority ?? null } : null,
        permanentDelegate: find("permanentDelegate")?.delegate ?? null,
        transferFeeBasisPoints: currentFee?.basisPoints ?? null,
        transferFeeMaximum: currentFee?.maximum ?? null,
        transferFeeScheduled: scheduledFee,
        transferHookProgramId: find("transferHook")?.programId ?? null,
        closeAuthority: find("mintCloseAuthority")?.closeAuthority ?? null,
      };
    },
  },
  {
    name: "get_largest_token_holders",
    title: "Largest token accounts of a mint",
    description: "The largest token accounts of a mint (getTokenLargestAccounts, at most 20) with their share of supply. These are token accounts, not wallets: one wallet can own several, and pools or bonding curves show up as large accounts. The public mainnet RPC usually refuses this method; set SOLANA_RPC_URL to a provider that serves it.",
    inputSchema: input({
      mint: addressArg("Base58 mint address"),
      limit: { type: "integer", minimum: 1, maximum: 20, description: "How many (default 20, max 20)" },
    }, ["mint"]),
    outputSchema: obj({
      mint: str(), decimals: int(), supply: str(), uiSupply: str(),
      accounts: arr(obj({ rank: int(), tokenAccount: str(), amount: str(), uiAmount: str(), pctOfSupply: nullable(num()) })),
      note: str(),
    }),
    async handler({ mint, limit = 20 }, { rpc, signal }) {
      assertAddress(mint, "mint");
      let largest;
      try {
        largest = await rpc.call("getTokenLargestAccounts", [mint, { commitment: COMMITMENT }], { signal });
      } catch (err) {
        if (!(err instanceof RpcError) || err.name === "RpcTimeoutError") throw err;
        throw new RpcError(`${rpc.host} refused getTokenLargestAccounts (${err.message.replace(/^getTokenLargestAccounts: /, "")}). The public mainnet endpoint commonly refuses or rate-limits this method. Set SOLANA_RPC_URL to an RPC provider that serves it (many keyed free tiers do).`, { method: err.method, code: err.code, status: err.status });
      }
      const supply = await rpc.call("getTokenSupply", [mint, { commitment: COMMITMENT }], { signal });
      const total = BigInt(supply.value.amount);
      const decimals = supply.value.decimals;
      const accounts = (largest.value || []).slice(0, limit).map((a, idx) => ({
        rank: idx + 1, tokenAccount: a.address, amount: a.amount,
        uiAmount: a.uiAmountString ?? formatUnits(BigInt(a.amount), a.decimals ?? decimals),
        // Percent with 4 decimals, rounded half up, in integer math so huge supplies stay exact.
        pctOfSupply: total > 0n ? Number(((BigInt(a.amount) * 2000000n) / total + 1n) / 2n) / 10000 : null,
      }));
      return {
        mint, decimals, supply: supply.value.amount, uiSupply: formatUnits(total, decimals), accounts,
        note: "Token accounts, not wallets. Resolve owners with get_account_info on each tokenAccount; pools and bonding curves are program-owned.",
      };
    },
  },
  {
    name: "get_priority_fees",
    title: "Recent priority fees",
    description: "Recent prioritization fees (getRecentPrioritizationFees, about the last 150 slots) summarized as min, median, p75, p90 and max in micro-lamports per compute unit. The RPC gives one value per slot: the lowest fee paid by a transaction that write-locked all the given accounts, so these are floors and zeros are common. Pass up to 128 accounts your transaction will write to; with none the sample is network-wide.",
    inputSchema: input({
      accounts: { type: "array", items: addressArg("Base58 account"), maxItems: 128, description: "Writable accounts to scope the sample to (optional)" },
    }),
    outputSchema: obj({
      unit: str(), accounts: arr(str()), samples: int("Slots sampled"), nonZeroSamples: int(),
      slotFrom: nullable(int()), slotTo: nullable(int()),
      min: nullable(int()), median: nullable(int()), p75: nullable(int()), p90: nullable(int()), max: nullable(int()),
      method: str(),
    }),
    async handler({ accounts = [] }, { rpc, signal }) {
      accounts.forEach((a, i) => assertAddress(a, `accounts[${i}]`));
      const r = await rpc.call("getRecentPrioritizationFees", [accounts], { signal });
      const rows = Array.isArray(r) ? r : [];
      const fees = rows.map((x) => x.prioritizationFee).filter((n) => typeof n === "number").sort((a, b) => a - b);
      const slots = rows.map((x) => x.slot).filter((n) => typeof n === "number");
      return {
        unit: "micro-lamports per compute unit", accounts, samples: fees.length, nonZeroSamples: fees.filter((f) => f > 0).length,
        slotFrom: slots.length ? Math.min(...slots) : null, slotTo: slots.length ? Math.max(...slots) : null,
        min: fees.length ? fees[0] : null, median: percentile(fees, 50), p75: percentile(fees, 75), p90: percentile(fees, 90),
        max: fees.length ? fees[fees.length - 1] : null,
        method: "nearest-rank percentiles over one value per slot, as returned by the RPC",
      };
    },
  },
  {
    name: "get_slot_and_health",
    title: "Slot, epoch, version and health",
    description: "Where the chain is and whether the RPC is healthy: current slot, block height, epoch and progress through it, the node's solana-core version, and getHealth. Useful as a first call to check the connection.",
    inputSchema: input({}),
    outputSchema: obj({
      rpc: str("RPC host (no path or key)"), slot: int(), blockHeight: int(), epoch: int(), slotIndex: int(), slotsInEpoch: int(),
      epochProgressPct: num(), transactionCount: nullable(int()),
      solanaCore: nullable(str()), featureSet: nullable(int()),
      health: { type: "string", enum: ["ok", "unhealthy", "unknown"] }, healthDetail: nullable(str()),
    }),
    async handler(_args, { rpc, signal }) {
      const [epoch, version, health] = await Promise.all([
        rpc.call("getEpochInfo", [{ commitment: COMMITMENT }], { signal }),
        rpc.call("getVersion", [], { signal }).catch((e) => ({ error: e })),
        rpc.call("getHealth", [], { signal }).then((v) => ({ value: v }), (e) => ({ error: e })),
      ]);
      let h = "unknown", detail = null;
      if (health.value === "ok") h = "ok";
      else if (health.error) { detail = health.error.message; h = health.error.code === -32005 ? "unhealthy" : "unknown"; }
      else detail = `getHealth returned ${JSON.stringify(health.value)}`;
      return {
        rpc: rpc.host, slot: epoch.absoluteSlot, blockHeight: epoch.blockHeight, epoch: epoch.epoch,
        slotIndex: epoch.slotIndex, slotsInEpoch: epoch.slotsInEpoch,
        epochProgressPct: Math.round((epoch.slotIndex / epoch.slotsInEpoch) * 10000) / 100,
        transactionCount: epoch.transactionCount ?? null,
        solanaCore: version.error ? null : (version["solana-core"] ?? null), featureSet: version.error ? null : (version["feature-set"] ?? null),
        health: h, healthDetail: detail,
      };
    },
  },
];

// ---------- transactions ----------

/**
 * getTransaction asks for the highest transaction version we know (1). If the node does not know that version
 * it falls back to 0; if the node says the transaction needs a higher version, it retries with the one named.
 */
async function getTransactionAnyVersion(rpc, signature, signal) {
  const ask = (v) => rpc.call("getTransaction", [signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: v, commitment: COMMITMENT }], { signal });
  try {
    return await ask(1);
  } catch (err) {
    if (!(err instanceof RpcError)) throw err;
    const m = /maxSupportedTransactionVersion\\?"?:?\s*(\d+)/.exec(err.message);
    if (err.code === -32015 && m && Number(m[1]) !== 1) return ask(Number(m[1]));
    if (err.code === -32602 && /version/i.test(err.message)) return ask(0);
    throw err;
  }
}

/** Turn a jsonParsed getTransaction result into the summary the tool returns. Exported for tests. */
export function summarizeTransaction(signature, tx) {
  const msg = tx.transaction?.message || {};
  const meta = tx.meta || {};
  const keys = (msg.accountKeys || []).map((k) => (typeof k === "string" ? { pubkey: k, signer: false } : k));
  const signers = keys.filter((k) => k.signer).map((k) => k.pubkey);

  const programs = new Map();
  const bump = (ix, field) => {
    const id = ix.programId ?? (typeof ix.programIdIndex === "number" ? keys[ix.programIdIndex]?.pubkey : null);
    if (!id) return;
    const p = programs.get(id) || { programId: id, name: programName(id) ?? ix.program ?? null, topLevelInstructions: 0, innerInstructions: 0 };
    if (!p.name && ix.program) p.name = ix.program;
    p[field]++;
    programs.set(id, p);
  };
  for (const ix of msg.instructions || []) bump(ix, "topLevelInstructions");
  for (const group of meta.innerInstructions || []) for (const ix of group.instructions || []) bump(ix, "innerInstructions");

  const solChanges = [];
  (meta.preBalances || []).forEach((pre, i) => {
    const post = meta.postBalances?.[i];
    if (typeof post !== "number" || post === pre) return;
    solChanges.push({ account: keys[i]?.pubkey ?? `#${i}`, preLamports: pre, postLamports: post, changeLamports: post - pre, changeSol: toSol(post - pre) });
  });
  solChanges.sort((a, b) => Math.abs(b.changeLamports) - Math.abs(a.changeLamports));

  const byIndex = new Map();
  for (const [side, list] of [["pre", meta.preTokenBalances], ["post", meta.postTokenBalances]]) {
    for (const b of list || []) {
      const key = `${b.accountIndex}:${b.mint}`;
      const row = byIndex.get(key) || { accountIndex: b.accountIndex, mint: b.mint, owner: b.owner ?? null, decimals: b.uiTokenAmount?.decimals ?? 0, pre: 0n, post: 0n };
      row[side] = BigInt(b.uiTokenAmount?.amount ?? "0");
      if (!row.owner && b.owner) row.owner = b.owner;
      byIndex.set(key, row);
    }
  }
  const tokenChanges = [...byIndex.values()]
    .filter((r) => r.pre !== r.post)
    .map((r) => ({
      tokenAccount: keys[r.accountIndex]?.pubkey ?? `#${r.accountIndex}`, owner: r.owner, mint: r.mint, decimals: r.decimals,
      pre: formatUnits(r.pre, r.decimals), post: formatUnits(r.post, r.decimals), change: formatUnits(r.post - r.pre, r.decimals),
    }));

  return {
    signature, slot: tx.slot, blockTime: tx.blockTime ?? null, time: isoTime(tx.blockTime),
    version: tx.version ?? null,
    status: meta.err ? "failed" : "success", error: meta.err ?? null,
    fee: meta.fee ?? 0, feeSol: toSol(meta.fee ?? 0), computeUnitsConsumed: meta.computeUnitsConsumed ?? null,
    feePayer: keys[0]?.pubkey ?? null, signers,
    programs: [...programs.values()], solChanges, tokenChanges,
    logMessageCount: (meta.logMessages || []).length,
  };
}
