import assert from "node:assert/strict";
import { test } from "node:test";
import { fromB64, labels, lockKey, open, openJson, openVault, passphraseProblem, randomBytes, seal, sealJson, suggestPassphrase, toB64, unlockKey } from "./vault-crypto.js";

const id = "3f0c1d6e-0000-4000-8000-000000000001";
const other = "3f0c1d6e-0000-4000-8000-000000000002";
const FAST = 1000;

test("the right passphrase opens the vault key, a wrong one gives null", async () => {
  const secret = randomBytes(32);
  const v = { id, ...(await lockKey(secret, "correct horse battery", id, FAST)) };
  assert.deepEqual(await unlockKey(v, "  correct horse  battery "), secret);
  assert.equal(await unlockKey(v, "correct horse batterz"), null);
  assert.equal(await unlockKey({ ...v, id: other }, "correct horse battery"), null);
});

test("a new passphrase keeps the same vault key", async () => {
  const secret = randomBytes(32);
  const a = await openVault(secret);
  const v = { id, ...(await lockKey(secret, "another passphrase", id, FAST)) };
  const b = await openVault((await unlockKey(v, "another passphrase"))!);
  assert.equal(a.proof, b.proof);
  const sealed = await sealJson(a.fileKey, { title: "x" }, labels.meta(id));
  assert.deepEqual(await openJson(b.fileKey, sealed, labels.meta(id)), { title: "x" });
});

test("changed bytes, swapped documents and swapped kinds are refused", async () => {
  const { fileKey } = await openVault(randomBytes(32));
  const data = randomBytes(5000);
  const sealed = await seal(fileKey, data, labels.file(id));
  assert.equal(sealed.length, data.length + 28);
  assert.deepEqual(await open(fileKey, sealed, labels.file(id)), data);
  await assert.rejects(open(fileKey, sealed, labels.file(other)));
  await assert.rejects(open(fileKey, sealed, labels.meta(id)));
  const bad = sealed.slice();
  bad[100] ^= 1;
  await assert.rejects(open(fileKey, bad, labels.file(id)));
});

test("sealing twice never gives the same bytes; the proof is not the key", async () => {
  const secret = randomBytes(32);
  const v = await openVault(secret);
  const data = randomBytes(64);
  assert.notDeepEqual(await seal(v.fileKey, data, "a"), await seal(v.fileKey, data, "a"));
  assert.notEqual(v.proof, toB64(secret));
});

test("base64 survives large files", () => {
  const big = new Uint8Array(200_000).map((_, i) => i % 251);
  assert.deepEqual(fromB64(toB64(big)), big);
});

test("passphrases", () => {
  const p = suggestPassphrase();
  assert.match(p, /^[a-z]{6}(-[a-z]{6}){3}$/);
  assert.notEqual(p, suggestPassphrase());
  assert.equal(passphraseProblem(p), null);
  for (const bad of ["short", "12345678901234567", "aaaaaaaaaaaaaaaaaa"]) assert.ok(passphraseProblem(bad), bad);
});
