import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parseSemver } from "./release-meta.mjs";
import { parseMinisignPubkey, verifyFileMinisign } from "./release-verify.mjs";

const generated = ["SHA256SUMS.txt", "latest.json", "release-notes.md"];
const read = path => readFileSync(path, "utf8");
const json = path => JSON.parse(read(path));
const token = s => typeof s === "string" && /^[a-zA-Z0-9][\w.-]*$/.test(s);

export function validateConfig(config, version = "0.0.0", tag = "v" + version) {
  if (config.schema_version !== 1 || !token(config.slug) ||
      !["optional", "required"].includes(config.minisign) ||
      !Array.isArray(config.artifacts) || !config.artifacts.length ||
      !Array.isArray(config.extraAssets ?? []) || parseSemver(tag).version !== version ||
      (config.legacyAndroidInPlatforms !== undefined && typeof config.legacyAndroidInPlatforms !== "boolean"))
    throw Error("Invalid release config or version");
  const specs = new Map();
  function add(spec, extra) {
    const { pattern, platformKeys = [], flavorGroup, flavor, optional = false } = spec;
    const name = pattern.replaceAll("{slug}", config.slug).replaceAll("{version}", version).replaceAll("{tag}", tag);
    if (!/^[a-zA-Z0-9][\w.+-]*$/.test(name) || generated.includes(name) || name.endsWith(".sig") ||
        specs.has(name) || typeof optional !== "boolean" ||
        !Array.isArray(platformKeys) || !platformKeys.every(token) ||
        (!extra && (!platformKeys.length || typeof spec.minisign !== "boolean")) ||
        ((flavorGroup !== undefined || flavor !== undefined) && !(token(flavorGroup) && token(flavor))))
      throw Error("Invalid or duplicate release asset: " + name);
    if (/-debug\.apk|android-aarch64-debug/i.test(name) || platformKeys.some(key => /^android-.*-debug$/i.test(key)))
      throw Error("Forbidden debug APK: " + name);
    const isAndroid = !extra && (/\.apk$/i.test(name) || platformKeys.some(key => key.startsWith("android-")));
    if (!extra && !isAndroid && config.minisign === "required" && !spec.minisign)
      throw Error("Desktop artifact cannot disable minisign when minisign=required: " + name);
    // Source archives and license files belong to extraAssets, never the signing plan.
    const sign = !extra && !isAndroid && spec.minisign;
    specs.set(name, { name, platformKeys, flavorGroup, flavor, optional, sign, isAndroid });
  }
  for (const spec of config.artifacts) add(spec, false);
  for (const extra of config.extraAssets ?? []) add(typeof extra === "string" ? { pattern: extra } : extra, true);
  return specs;
}

export function assertConfigPubkey(config, rootDir = process.cwd()) {
  if (config.minisign === "required" && (typeof config.pubkeyPath !== "string" || !config.pubkeyPath.trim()))
    throw Error("Missing pubkeyPath for minisign=required");
  if (config.pubkeyPath !== undefined) {
    if (typeof config.pubkeyPath !== "string" || !config.pubkeyPath.trim())
      throw Error("Invalid pubkeyPath");
    parseMinisignPubkey(read(resolve(rootDir, config.pubkeyPath)));
  }
}

function inspect({ config, dir, tag, version }, packing) {
  const specs = validateConfig(config, version, tag);
  if (!lstatSync(dir).isDirectory()) throw Error("Expected release directory");
  const names = readdirSync(dir).sort();
  const files = [], signatures = new Set(), flavors = new Map(), keys = new Set();
  for (const name of names) {
    const stat = lstatSync(join(dir, name));
    if (!stat.isFile() || !stat.size || stat.nlink !== 1)
      throw Error("Unexpected or empty release artifact: " + name);
    if (packing && generated.includes(name)) continue;
    if (packing && name.endsWith(".sig")) {
      const base = name.slice(0, -4);
      if (!specs.get(base)?.sign || !names.includes(base)) throw Error("Orphan signature: " + name);
      signatures.add(base);
      continue;
    }
    const spec = specs.get(name);
    if (!spec) throw Error("Unexpected release artifact: " + name);
    const { flavorGroup, flavor, platformKeys } = spec;
    if (flavorGroup) {
      if (flavors.has(flavorGroup) && flavors.get(flavorGroup) !== flavor)
        throw Error("Mixed flavors: " + flavorGroup);
      flavors.set(flavorGroup, flavor);
    }
    for (const key of platformKeys) {
      if (keys.has(key)) throw Error("Duplicate platform: " + key);
      keys.add(key);
    }
    files.push(spec);
  }
  for (const { name, optional, flavorGroup, flavor } of specs.values()) {
    if (optional || (flavors.has(flavorGroup) && flavors.get(flavorGroup) !== flavor)) continue;
    if (!names.includes(name)) throw Error("Missing required artifact: " + name);
  }
  if (!keys.size) throw Error("No platform artifacts");
  return { files, signatures };
}

export function planSign(options) {
  const { files } = inspect(options, false);
  if (options.skipSign) {
    if (options.config.minisign !== "optional") throw Error("Signatures required");
    return [];
  }
  return files.filter(file => file.sign).map(file => file.name);
}

export function validateAndroidMeta({ package_name, version_code, cert_sha256 }) {
  if (typeof package_name !== "string" || !/^[a-zA-Z]\w*(?:\.[a-zA-Z]\w*)+$/.test(package_name) ||
      !Number.isSafeInteger(version_code) || version_code < 1 || version_code > 2100000000 ||
      typeof cert_sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(cert_sha256))
    throw Error("Invalid Android metadata");
  return { package_name, version_code, cert_sha256: cert_sha256.toLowerCase() };
}

async function digest(path) {
  const sha = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    sha.update(chunk);
    size += chunk.length;
  }
  return { sha256: sha.digest("hex"), size };
}

export function releaseNotes({ repo, tag, notes, platforms, android, signerWorkflow }) {
  const links = [...new Set([
    ...Object.values(platforms).map(p => p.url),
    ...Object.values(android ?? {}).map(p => p.url),
  ])];
  const attestCmd = signerWorkflow
    ? `    gh attestation verify FILE --repo ${repo} --signer-workflow ${signerWorkflow}`
    : `    gh attestation verify FILE --repo ${repo}`;
  return [
    "### Downloads", "",
    ...links.map(url => "- [" + url.split("/").at(-1) + "](" + url + ")"),
    "",
    "macOS：打开 DMG，将应用拖入「应用程序」。-unsigned 为临时签名（ad-hoc），没有 Developer ID 公证。首次打开若被拦截，请先核实来源，再到「系统设置 → 隐私与安全性 → 仍要打开」。",
    "Windows：运行安装程序。没有受信任的代码签名或信誉不足时，SmartScreen 可能提示风险，请先验证文件和来源。",
    "Android：如提供 APK，请核对应用签名证书指纹；覆盖安装需使用兼容的签名证书，也支持通过 Obtainium 跟踪 GitHub Releases 更新。",
    "",
    "SHA256SUMS.txt 用于检查文件完整性。更新签名不能替代操作系统的代码签名。可按发布页提供的来源证明或不可变发布记录验证文件：",
    "", "    sha256sum -c SHA256SUMS.txt",
    attestCmd,
    "    gh release verify-asset " + tag + " FILE --repo " + repo,
    "", "## What's Changed", "", notes, "",
  ].join("\n");
}

export async function packRelease(options) {
  const { config, dir, version, tag, repo, rootDir = process.cwd(), pubkey, androidMeta,
    notes = "", pubDate = new Date().toISOString(), requireSignatures = false, signerWorkflow } = options;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^\d{4}-\d\d-\d\dT/.test(pubDate) || !Number.isFinite(Date.parse(pubDate)))
    throw Error("Invalid repository or publication date");
  const { files, signatures } = inspect(options, true);
  let key;
  if (config.minisign === "required" || signatures.size || requireSignatures) {
    if (!pubkey && !config.pubkeyPath) throw Error("Missing Minisign public key");
    key = parseMinisignPubkey(pubkey || read(resolve(rootDir, config.pubkeyPath)));
  }

  const platforms = Object.create(null);
  const android = Object.create(null);
  const sums = [];
  const base = "https://github.com/" + repo + "/releases/";
  let hasAndroid = false;

  for (const { name, platformKeys, sign, isAndroid } of files) {
    const path = join(dir, name);
    let result;
    if (key && sign) {
      if (!signatures.has(name)) throw Error("Missing signature: " + name);
      const signature = read(path + ".sig").trim();
      result = await verifyFileMinisign(path, signature, key, name, version);
      result.signature = signature;
    } else result = await digest(path);
    sums.push(result.sha256 + "  " + name);
    const entry = { url: base + "download/" + tag + "/" + name, ...result };
    if (isAndroid) {
      hasAndroid = true;
      for (const platform of platformKeys) android[platform] = entry;
    } else {
      for (const platform of platformKeys) platforms[platform] = entry;
    }
  }

  if (hasAndroid) {
    if (androidMeta === undefined) throw Error("Missing verified Android metadata for APK artifact");
    const validated = validateAndroidMeta(androidMeta);
    for (const [platform, entry] of Object.entries(android)) {
      Object.assign(entry, validated);
      if (config.legacyAndroidInPlatforms) platforms[platform] = entry;
    }
  } else if (androidMeta !== undefined) {
    throw Error("Missing Android APK");
  }

  const manifest = {
    schema_version: 1, version, tag, pub_date: pubDate,
    notes, url: base + "tag/" + tag, platforms,
    ...(hasAndroid ? { android } : {}),
  };
  const sumPath = join(dir, "SHA256SUMS.txt");
  writeFileSync(sumPath, sums.join("\n") + "\n");
  const saved = read(sumPath).trimEnd().split("\n");
  if (saved.length !== files.length) throw Error("Invalid checksum count");
  for (const [i, { name }] of files.entries()) {
    const { sha256 } = await digest(join(dir, name));
    if (saved[i] !== sums[i] || sums[i] !== sha256 + "  " + name)
      throw Error("Checksum mismatch: " + name);
  }
  writeFileSync(join(dir, "latest.json"), JSON.stringify(manifest, null, 2) + "\n");
  writeFileSync(join(dir, "release-notes.md"), releaseNotes({
    repo, tag, notes, platforms, android: hasAndroid ? android : undefined, signerWorkflow,
  }));
  return manifest;
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; }
  catch { return false; }
})();

if (isMain) {
  const str = { type: "string" }, flag = { type: "boolean" };
  const { values: args } = parseArgs({ options: {
    config: str, dir: str, tag: str, version: str, repo: str, notes: str,
    "validate-config": flag, "plan-sign": flag, pack: flag, "skip-sign": flag,
    "require-signatures": flag, "pubkey-env": str, "notes-file": str,
    "android-meta": str, "pub-date": str, "signer-workflow": str,
  } });
  const modes = [args["validate-config"], args["plan-sign"], args.pack].filter(Boolean).length;
  if (modes !== 1 || !args.config)
    throw Error("Use exactly one of --validate-config, --plan-sign, or --pack with --config");
  const config = json(args.config);
  const rootDir = dirname(resolve(args.config));
  if (args["validate-config"]) {
    const ver = args.version ?? "0.0.0";
    const t = args.tag ?? "v" + ver;
    validateConfig(config, ver, t);
    assertConfigPubkey(config, rootDir);
    console.log(JSON.stringify({ ok: true, slug: config.slug, minisign: config.minisign }));
  } else {
    if (!args.tag || !args.version || (args["notes-file"] && args.notes !== undefined) || (args.pack && args["skip-sign"]))
      throw Error("Use --plan-sign or --pack with --config --dir --tag --version");
    const options = { config, rootDir, dir: args.dir, version: args.version, tag: args.tag };
    if (args["plan-sign"]) {
      for (const name of planSign({ ...options, skipSign: args["skip-sign"] })) console.log(name);
    } else {
      await packRelease({ ...options, repo: args.repo, pubDate: args["pub-date"],
        pubkey: args["pubkey-env"] ? process.env[args["pubkey-env"]] : undefined,
        notes: args["notes-file"] ? read(args["notes-file"]).trim() : args.notes,
        androidMeta: args["android-meta"] ? json(args["android-meta"]) : undefined,
        requireSignatures: args["require-signatures"],
        signerWorkflow: args["signer-workflow"],
      });
    }
  }
}
