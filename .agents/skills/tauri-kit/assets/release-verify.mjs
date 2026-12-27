import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream, readFileSync, realpathSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

function decode(raw, label) {
  const bytes = Buffer.from(raw, "base64");
  if (!bytes.length || bytes.toString("base64") !== raw)
    throw Error("Invalid Minisign base64: " + label);
  return bytes;
}

function lines(raw, count, label) {
  const bytes = decode(raw.toString().trim(), label);
  const text = new TextDecoder("utf8", { fatal: true }).decode(bytes);
  const parts = text.replace(/\r?\n$/, "").split(/\r?\n/);
  if (parts.length !== count || !parts[0].startsWith("untrusted comment:"))
    throw Error("Invalid Minisign " + label);
  return parts;
}

export function parseMinisignPubkey(raw) {
  const [, payload] = lines(raw, 2, "public key");
  const bin = decode(payload, "public key");
  if (bin.length !== 42 || bin.toString("latin1", 0, 2) !== "Ed")
    throw Error("Invalid Minisign public key payload");
  const keyObject = createPublicKey({
    key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), bin.subarray(10)]),
    format: "der", type: "spki",
  });
  return { keyId: bin.toString("hex", 2, 10), keyObject };
}

export function parseMinisignSig(raw, label = "signature") {
  const [, payload, comment, global] = lines(raw, 4, label);
  const bin = decode(payload, label);
  const alg = bin.toString("latin1", 0, 2);
  const globalSig = decode(global, label);
  const prefix = "trusted comment: ";
  if (bin.length !== 74 || !["ED", "Ed"].includes(alg) ||
      !comment.startsWith(prefix) || globalSig.length !== 64)
    throw Error("Invalid Minisign signature: " + label);
  return {
    alg, keyId: bin.toString("hex", 2, 10), sigBytes: bin.subarray(10),
    tcBody: comment.slice(prefix.length), globalSig,
  };
}

export function validateTrustedComment(tcBody, expectedFile, expectedVersion, label = expectedFile) {
  const fields = new Map();
  for (const part of tcBody.split("\t")) {
    const match = /^(file|version):(.*)$/.exec(part);
    if (!match) continue;
    if (fields.has(match[1])) throw Error("Duplicate " + match[1] + " field in " + label);
    fields.set(match[1], match[2]);
  }
  if (!expectedFile || fields.get("file") !== expectedFile)
    throw Error("Signature file mismatch: " + label);
  const version = fields.get("version")?.replace(/^[vV]/, "");
  if (!version || version !== expectedVersion.replace(/^[vV]/, ""))
    throw Error("Signature version mismatch: " + label);
}

export async function verifyFileMinisign(filePath, sigRaw, pubkey, expectedFile, expectedVersion) {
  const sig = parseMinisignSig(sigRaw, expectedFile);
  if (sig.keyId !== pubkey.keyId) throw Error("Signature key mismatch: " + expectedFile);
  validateTrustedComment(sig.tcBody, expectedFile, expectedVersion);
  const global = Buffer.concat([sig.sigBytes, Buffer.from(sig.tcBody)]);
  if (!verify(null, global, pubkey.keyObject, sig.globalSig))
    throw Error("Trusted comment signature verification failed: " + expectedFile);

  const sha = createHash("sha256");
  const prehash = sig.alg === "ED" ? createHash("blake2b512") : null;
  const chunks = [];
  let size = 0;
  for await (const chunk of createReadStream(filePath)) {
    size += chunk.length;
    sha.update(chunk);
    if (prehash) prehash.update(chunk);
    else chunks.push(chunk);
  }
  const data = prehash ? prehash.digest() : Buffer.concat(chunks);
  if (!size || !verify(null, data, pubkey.keyObject, sig.sigBytes))
    throw Error("Signature verification failed: " + expectedFile);
  return { sha256: sha.digest("hex"), size };
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; }
  catch { return false; }
})();

if (isMain) {
  const str = { type: "string" };
  const { values: { pubkey, file, sig, version } } = parseArgs({
    options: { pubkey: str, file: str, sig: str, version: str },
  });
  const key = pubkey === "env" ? process.env.UPDATE_PUBKEY :
    process.env[pubkey] ?? readFileSync(pubkey, "utf8");
  console.log(JSON.stringify(await verifyFileMinisign(file, readFileSync(sig),
    parseMinisignPubkey(key), basename(file), version)));
}
