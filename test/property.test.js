import test from "node:test";
import assert from "node:assert/strict";
import { assertAddress, assertSignature, InvalidInputError } from "../src/index.js";

function encode(bytes) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let value = BigInt("0x" + bytes.toString("hex"));
  let result = "";
  while (value) {
    result = alphabet[Number(value % 58n)] + result;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    result = "1" + result;
  }
  return result;
}

test("base58 validators enforce decoded size and alphabet (seed 5281)", () => {
  let seed = 5281;
  const byte = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 24;
  for (const [size, check] of [[32, assertAddress], [64, assertSignature]]) {
    for (let i = 0; i < 2000; i++) {
      const length = size + (i % 5) - 2;
      const bytes = Buffer.from(Array.from({ length }, byte));
      if (i < 5) bytes.fill(0);
      else if (i % 3 === 0) bytes.fill(0, 0, byte() % length);
      const encoded = encode(bytes);
      if (length === size) assert.equal(check(encoded), encoded);
      else assert.throws(() => check(encoded), InvalidInputError);
      const at = byte() % encoded.length;
      const broken = encoded.slice(0, at) + "0OIl "[byte() % 5] + encoded.slice(at + 1);
      assert.throws(() => check(broken), InvalidInputError);
    }
  }
});
