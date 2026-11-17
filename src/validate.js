// Input checking: base58 Solana addresses and signatures, and a small JSON Schema subset validator that covers
// exactly the keywords this server's schemas use (so inputSchema is the one source of truth for tool arguments).

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Thrown for bad tool arguments. The message is written for the model that sent them. */
export class InvalidInputError extends Error {
  constructor(message) {
    super(message);
    this.name = "InvalidInputError";
  }
}

/** Decode base58 to bytes, or return null if a character is outside the alphabet. */
export function b58decode(text) {
  let n = 0n;
  for (const ch of text) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  const out = [];
  while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const ch of text) { if (ch !== "1") break; out.unshift(0); }
  return Uint8Array.from(out);
}

function checkB58(value, bytes, what, field) {
  if (typeof value !== "string" || value.length === 0) throw new InvalidInputError(`${field}: expected a base58 ${what} string`);
  if (value.length > 100) throw new InvalidInputError(`${field}: too long to be a Solana ${what}`);
  const decoded = b58decode(value);
  if (!decoded) throw new InvalidInputError(`${field}: "${value.slice(0, 16)}" contains characters that are not base58 (0, O, I and l are not allowed)`);
  if (decoded.length !== bytes) throw new InvalidInputError(`${field}: not a Solana ${what} (decodes to ${decoded.length} bytes, expected ${bytes})`);
  return value;
}

/** A 32-byte base58 public key (wallet, mint, program or any account). Returns it, or throws InvalidInputError. */
export function assertAddress(value, field = "address") { return checkB58(value, 32, "address", field); }

/** A 64-byte base58 transaction signature. Returns it, or throws InvalidInputError. */
export function assertSignature(value, field = "signature") { return checkB58(value, 64, "transaction signature", field); }

const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);

/**
 * Validate a value against a JSON Schema subset: type (string or list, "integer" accepted where "number" is),
 * properties, required, additionalProperties: false, items, enum, minimum, maximum, minItems, maxItems,
 * minLength, maxLength, pattern. Returns a list of problems (empty when valid).
 * @param {any} value @param {object} schema @param {string} [path]
 * @returns {string[]}
 */
export function validateSchema(value, schema, path = "$") {
  const errors = [];
  if (!schema || typeof schema !== "object") return errors;
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const t = typeOf(value);
    const ok = types.includes(t) || (t === "integer" && types.includes("number"));
    if (!ok) { errors.push(`${path}: expected ${types.join(" or ")}, got ${t}`); return errors; }
  }
  if (schema.enum && !schema.enum.some((e) => e === value)) errors.push(`${path}: must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(", ")}`);
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: must be >= ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: must be <= ${schema.maximum}`);
  }
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${path}: must be at least ${schema.minLength} characters`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${path}: must be at most ${schema.maxLength} characters`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      const what = schema.description ? `not a valid ${schema.description.replace(/^Base58 /, "base58 ")}` : "invalid";
      errors.push(`${path}: "${value.length > 24 ? value.slice(0, 24) + "…" : value}" is ${what} (must match ${schema.pattern})`);
    }
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path}: needs at least ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path}: at most ${schema.maxItems} items`);
    if (schema.items) value.forEach((v, i) => errors.push(...validateSchema(v, schema.items, `${path}[${i}]`)));
  }
  if (typeOf(value) === "object") {
    for (const key of schema.required || []) if (!(key in value)) errors.push(`${path}: missing required property "${key}"`);
    const props = schema.properties || {};
    for (const [k, v] of Object.entries(value)) {
      if (props[k]) errors.push(...validateSchema(v, props[k], `${path}.${k}`));
      else if (schema.additionalProperties === false) errors.push(`${path}: unknown property "${k}" (allowed: ${Object.keys(props).join(", ") || "none"})`);
    }
  }
  return errors;
}
