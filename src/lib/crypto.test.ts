import assert from "node:assert/strict";
import { test } from "node:test";
import { fromB64, importPrivateKey, keyFromSecret, labels, matchNumber, newKeyPair, open, openJson, openSealedTo, openVault, randomBytes, seal, sealJson, sealTo, toB64 } from "./crypto.js";

const id = "3f0c1d6e-0000-4000-8000-000000000001";
const other = "3f0c1d6e-0000-4000-8000-000000000002";

test("a vault key sealed to one person opens for them and nobody else", async () => {
  const secret = randomBytes(32);
  const label = labels.member(id, 1, "key-a");
  const a = await newKeyPair();
  const b = await newKeyPair();
  const sealed = await sealTo(a.publicKey, secret, label);
  const asA = { publicKey: a.publicKey, privateKey: await importPrivateKey(a.privateKey) };
  const asB = { publicKey: b.publicKey, privateKey: await importPrivateKey(b.privateKey) };
  assert.deepEqual(await openSealedTo(asA, sealed, label), secret);
  await assert.rejects(openSealedTo(asB, sealed, label));
  await assert.rejects(openSealedTo(asA, sealed, labels.member(id, 2, "key-a")), "a key from before a removal");
  await assert.rejects(openSealedTo(asA, sealed, labels.member(id, 1, "key-b")), "someone else's copy");
  assert.notEqual(sealed, await sealTo(a.publicKey, secret, label));
});

test("the same vault key always gives the same proof, and the proof is not the key", async () => {
  const secret = randomBytes(32);
  const a = await openVault(secret);
  assert.equal(a.proof, (await openVault(secret.slice())).proof);
  assert.notEqual(a.proof, (await openVault(randomBytes(32))).proof);
  assert.notEqual(a.proof, toB64(secret));
  const sealed = await sealJson(a.key, { title: "x" }, labels.meta(id));
  assert.deepEqual(await openJson(a.key, sealed, labels.meta(id)), { title: "x" });
});

test("changed bytes, swapped documents, swapped kinds and other purposes are refused", async () => {
  const secret = randomBytes(32);
  const key = await keyFromSecret(secret, "a");
  const data = randomBytes(5000);
  const sealed = await seal(key, data, labels.file(id));
  assert.equal(sealed.length, data.length + 28);
  assert.deepEqual(await open(key, sealed, labels.file(id)), data);
  await assert.rejects(open(key, sealed, labels.file(other)));
  await assert.rejects(open(key, sealed, labels.meta(id)));
  await assert.rejects(open(await keyFromSecret(secret, "b"), sealed, labels.file(id)));
  const bad = sealed.slice();
  bad[100] ^= 1;
  await assert.rejects(open(key, bad, labels.file(id)));
  assert.notDeepEqual(await seal(key, data, "a"), await seal(key, data, "a"));
});

test("the number to compare changes with the key, the person and the vault", async () => {
  const { publicKey } = await newKeyPair();
  const n = await matchNumber(id, "key-a", publicKey, 1000);
  assert.match(n, /^\d{4} \d{4} \d{4}$/);
  assert.equal(n, await matchNumber(id, "key-a", publicKey, 1000));
  assert.notEqual(n, await matchNumber(id, "key-a", (await newKeyPair()).publicKey, 1000));
  assert.notEqual(n, await matchNumber(id, "key-b", publicKey, 1000));
  assert.notEqual(n, await matchNumber(other, "key-a", publicKey, 1000));
});

test("base64 survives large files", () => {
  const big = new Uint8Array(200_000).map((_, i) => i % 251);
  assert.deepEqual(fromB64(toB64(big)), big);
});
