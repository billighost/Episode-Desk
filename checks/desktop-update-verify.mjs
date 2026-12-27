// Verify a Tauri updater signature (minisign format, Ed25519) against a
// downloaded release artifact, using only Node's crypto. Also proves that a
// tampered signature or tampered content is rejected.
//
// Usage:
//   node checks/desktop-update-verify.mjs --manifest <latest.json> --platform windows-x86_64 \
//     --file <setup.exe> [--sig <setup.exe.sig>] [--public-key <base64 key from tauri.conf.json>]
//
// Without --sig, the signature is read from the manifest entry for --platform.
// Without --public-key, the key is read from desktop/src-tauri/tauri.conf.json.
//
// Offline fixture (CI): checks/fixtures/desktop-update/{latest.json,update.bin,update.bin.pubkey}
// was signed with a throwaway key so the verifier can run in checks/desktop-verify.mjs.

import { strict as assert } from "node:assert";
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith("--")) continue;
    const value = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "1";
    args[key.slice(2)] = value;
  }
  return args;
}

function publicKeyFromConfig() {
  const conf = JSON.parse(
    readFileSync(path.join(ROOT, "desktop", "src-tauri", "tauri.conf.json"), "utf8"),
  );
  return conf.plugins?.updater?.pubkey;
}

function decodeMinisignPublicKey(b64) {
  const text = Buffer.from(b64, "base64").toString("utf8");
  const lines = text.trim().split(/\r?\n/);
  const blob = Buffer.from(lines[lines.length - 1], "base64");
  // 2-byte algorithm ("Ed") + 8-byte key id + 32-byte Ed25519 key
  assert.equal(blob.length, 42, "unexpected minisign public key length");
  return { keyId: blob.subarray(2, 10), ed25519: blob.subarray(10, 42) };
}

function decodeMinisignSignature(sigB64) {
  // Tauri wraps the 4-line minisign text as base64 in latest.json.
  const text = Buffer.from(sigB64, "base64").toString("utf8");
  const lines = text.trim().split(/\r?\n/);
  assert.ok(lines.length >= 4, "expected a 4-line minisign signature");
  const blob = Buffer.from(lines[1], "base64");
  assert.ok(blob.length >= 10 + 64, "unexpected minisign signature length");
  const trustedComment = lines[2];
  assert.ok(
    trustedComment.startsWith("trusted comment: "),
    "missing trusted comment line",
  );
  const globalSignature = Buffer.from(lines[3], "base64");
  assert.equal(globalSignature.length, 64, "unexpected global signature length");
  return {
    algorithm: blob.subarray(0, 2).toString("ascii"),
    keyId: blob.subarray(2, 10),
    signature: blob.subarray(10, 10 + 64),
    trustedComment,
    globalSignature,
  };
}

function ed25519PublicKey(raw) {
  // SPKI DER prefix for Ed25519 followed by the 32-byte key.
  const prefix = Buffer.from("302a300506032b6570032100", "hex");
  return createPublicKey({
    key: Buffer.concat([prefix, raw]),
    format: "der",
    type: "spki",
  });
}

export function verifyMinisign({ content, signatureB64, publicKeyB64 }) {
  const pub = decodeMinisignPublicKey(publicKeyB64);
  const sig = decodeMinisignSignature(signatureB64);
  if (!pub.keyId.equals(sig.keyId)) return { ok: false, reason: "key id mismatch" };
  let signed;
  if (sig.algorithm === "ED") {
    // Prehashed: Ed25519 over Blake2b-512 of the file.
    signed = createHash("blake2b512").update(content).digest();
  } else if (sig.algorithm === "Ed") {
    signed = content;
  } else {
    return { ok: false, reason: `unknown signature algorithm ${sig.algorithm}` };
  }
  const key = ed25519PublicKey(pub.ed25519);
  if (!verify(null, signed, key, sig.signature)) {
    return { ok: false, reason: "signature verification failed" };
  }
  // Global signature covers the primary signature bytes + the trusted comment
  // WITHOUT the "trusted comment: " prefix (matches minisign-verify).
  const globalMessage = Buffer.concat([
    sig.signature,
    Buffer.from(sig.trustedComment.slice("trusted comment: ".length), "utf8"),
  ]);
  if (!verify(null, globalMessage, key, sig.globalSignature)) {
    return { ok: false, reason: "global signature verification failed" };
  }
  return { ok: true, reason: null };
}

export function verifyReleaseArtifact({ manifest, platform, content, signature, publicKeyB64 }) {
  const entry = manifest.platforms?.[platform];
  assert.ok(entry, `manifest has no platform entry: ${platform}`);
  const sigText = signature ?? entry.signature;
  assert.ok(sigText, "manifest entry has no signature");

  const good = verifyMinisign({ content, signatureB64: sigText, publicKeyB64 });
  assert.equal(good.ok, true, `release signature should verify: ${good.reason}`);

  // Tampered signature: flip one byte in the signature blob (line 2).
  const lines = Buffer.from(sigText, "base64").toString("utf8").trim().split(/\r?\n/);
  const blob = Buffer.from(lines[1], "base64");
  blob[10] ^= 0x01;
  lines[1] = blob.toString("base64");
  const badSig = verifyMinisign({
    content,
    signatureB64: Buffer.from(lines.join("\n"), "utf8").toString("base64"),
    publicKeyB64,
  });
  assert.equal(badSig.ok, false, "tampered signature must be rejected");

  // Tampered content: flip one byte of the artifact copy.
  const tampered = Buffer.from(content);
  tampered[tampered.length - 1] ^= 0x01;
  const badContent = verifyMinisign({
    content: tampered,
    signatureB64: sigText,
    publicKeyB64,
  });
  assert.equal(badContent.ok, false, "tampered content must be rejected");
  return { good, badSig, badContent, entry };
}

function runCli() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.manifest || !args.platform || !args.file) {
    console.error(
      "usage: node checks/desktop-update-verify.mjs --manifest <latest.json> --platform <key> --file <artifact> [--sig <file>] [--public-key <base64>]",
    );
    process.exit(2);
  }
  const manifest = JSON.parse(readFileSync(path.resolve(args.manifest), "utf8"));
  const content = readFileSync(path.resolve(args.file));
  const publicKey = args["public-key"] || publicKeyFromConfig();
  const signature = args.sig ? readFileSync(path.resolve(args.sig), "utf8") : undefined;
  const result = verifyReleaseArtifact({
    manifest,
    platform: args.platform,
    content,
    signature,
    publicKeyB64: publicKey,
  });
  console.log(`PASS signature verifies (${args.platform}, ${result.entry.url})`);
  console.log(`PASS tampered signature rejected (${result.badSig.reason})`);
  console.log(`PASS tampered content rejected (${result.badContent.reason})`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  runCli();
}
