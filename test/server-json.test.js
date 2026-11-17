// server.json is the MCP Registry entry (https://github.com/modelcontextprotocol/registry). These checks keep it in
// step with package.json and the server, and cover the schema's simple limits without a JSON Schema library.
// The full schema check is recorded in VERIFY.md (ajv against the 2025-12-11 schema).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SERVER_VERSION, configFromEnv } from "../src/index.js";

const read = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));
const server = read("server.json");
const pkg = read("package.json");

test("server.json matches package.json and the server version", () => {
  assert.match(server.$schema, /^https:\/\/static\.modelcontextprotocol\.io\/schemas\/\d{4}-\d{2}-\d{2}\/server\.schema\.json$/);
  assert.equal(server.name, pkg.mcpName, "the registry checks package.json mcpName against server.json name");
  assert.match(server.name, /^io\.github\.blixvip\/[a-zA-Z0-9._-]+$/);
  assert.equal(server.version, pkg.version);
  assert.equal(server.version, SERVER_VERSION);
  assert.ok(server.description.length >= 1 && server.description.length <= 100, "description is 1-100 characters");
  assert.ok(server.title.length <= 100);
  assert.equal(server.packages.length, 1);
  const [p] = server.packages;
  assert.equal(p.registryType, "npm");
  assert.equal(p.identifier, pkg.name);
  assert.equal(p.version, pkg.version);
  assert.equal(p.transport.type, "stdio");
  assert.ok(pkg.files.includes("server.json"));
});

test("every environment variable in server.json is one the server reads", () => {
  const names = server.packages[0].environmentVariables.map((v) => v.name);
  assert.deepEqual(names.sort(), ["SOLANA_MCP_RPS", "SOLANA_MCP_TIMEOUT_MS", "SOLANA_RPC_URL"]);
  // configFromEnv rejects bad values for each of them, which shows it reads them.
  for (const name of names) assert.throws(() => configFromEnv({ [name]: "not-valid" }), new RegExp(name));
  for (const v of server.packages[0].environmentVariables) assert.equal(v.isRequired, false);
});
