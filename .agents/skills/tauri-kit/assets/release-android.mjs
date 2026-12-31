import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const ZIP_EOCD = 0x06054b50;
const ZIP_CD = 0x02014b50;
const ZIP_LOCAL = 0x04034b50;
const PAGE_16K = 16384;
const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);

export function parseApkZipEntries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw Error("Invalid APK: file too short");
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === ZIP_EOCD && i + 22 + buf.readUInt16LE(i + 20) === buf.length) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw Error("Invalid APK: missing ZIP EOCD");
  const count = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (cdOffset + cdSize > eocdOffset) throw Error("Invalid APK: corrupt ZIP central directory");

  const entries = [];
  let pos = cdOffset;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > cdOffset + cdSize || buf.readUInt32LE(pos) !== ZIP_CD)
      throw Error("Invalid APK: corrupt ZIP entry header");
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    pos += 46 + nameLen + extraLen + commentLen;

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== ZIP_LOCAL)
      throw Error("Invalid APK: corrupt local header for " + name);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLen + localExtraLen;
    if (dataOffset + compSize > buf.length)
      throw Error("Invalid APK: entry payload out of bounds for " + name);
    entries.push({ name, method, compSize, uncompSize, dataOffset });
  }
  return entries;
}

export function verifyElf64PageAlignment(elfBuf, label, minAlign = PAGE_16K) {
  if (elfBuf.length < 64 || !elfBuf.subarray(0, 4).equals(ELF_MAGIC))
    throw Error("Invalid ELF header: " + label);
  const elfClass = elfBuf[4];
  const elfData = elfBuf[5];
  if (elfClass !== 2) return; // 32-bit ABI does not require 16 KB ELF64 LOAD alignment
  if (elfData !== 1) throw Error("Unsupported big-endian ELF64: " + label);
  const phoff = Number(elfBuf.readBigUInt64LE(32));
  const phentsize = elfBuf.readUInt16LE(54);
  const phnum = elfBuf.readUInt16LE(56);
  if (!phnum || phentsize < 56 || phoff + phentsize * phnum > elfBuf.length)
    throw Error("Invalid ELF64 program headers: " + label);
  let loadCount = 0;
  for (let i = 0; i < phnum; i++) {
    const off = phoff + i * phentsize;
    const pType = elfBuf.readUInt32LE(off);
    if (pType !== 1) continue; // PT_LOAD
    loadCount += 1;
    const pAlign = Number(elfBuf.readBigUInt64LE(off + 48));
    if (!Number.isSafeInteger(pAlign) || pAlign < minAlign || pAlign % minAlign !== 0)
      throw Error(`ELF64 PT_LOAD alignment ${pAlign} < ${minAlign} in ${label}`);
  }
  if (!loadCount) throw Error("ELF64 has no PT_LOAD segments: " + label);
}

export function inspectApk16kBuffer(buf) {
  const entries = parseApkZipEntries(buf);
  const soEntries = entries.filter(e => /^lib\/[^/]+\/.+\.so$/i.test(e.name));
  const checked = [];
  for (const entry of soEntries) {
    const abi = entry.name.split("/")[1];
    const is64 = abi === "arm64-v8a" || abi === "x86_64";
    if (!is64) continue;
    if (entry.method !== 0)
      throw Error(`Native library must be uncompressed (STORED) for 16 KB alignment: ${entry.name}`);
    if (entry.dataOffset % PAGE_16K !== 0)
      throw Error(`Native library ZIP offset ${entry.dataOffset} is not 16 KB aligned: ${entry.name}`);
    const payload = buf.subarray(entry.dataOffset, entry.dataOffset + entry.compSize);
    verifyElf64PageAlignment(payload, entry.name, PAGE_16K);
    checked.push(entry.name);
  }
  return { totalEntries: entries.length, soChecked: checked };
}

export function parseAapt2Badging(output) {
  const text = String(output ?? "");
  if (/^\s*application-debuggable\b/m.test(text))
    throw Error("Forbidden debuggable Android APK");
  const pkgLine = /^package:\s+(.+)$/m.exec(text)?.[1] ?? "";
  const pkg = /\bname='([^']+)'/.exec(pkgLine)?.[1];
  const vcRaw = /\bversionCode='(\d+)'/.exec(pkgLine)?.[1];
  const version_code = vcRaw ? Number(vcRaw) : NaN;
  if (!pkg || !/^[a-zA-Z]\w*(?:\.[a-zA-Z]\w*)+$/.test(pkg))
    throw Error("Invalid or missing Android package name in APK");
  if (!Number.isSafeInteger(version_code) || version_code < 1 || version_code > 2100000000)
    throw Error("Invalid or missing Android versionCode in APK");
  return { package_name: pkg, version_code };
}

export function assertManifestNotDebuggable(xmltreeOutput) {
  const text = String(xmltreeOutput ?? "");
  if (/android:debuggable(?:\([^)]*\))?=\(type 0x12\)0xffffffff/i.test(text) ||
      /android:debuggable(?:\([^)]*\))?=true\b/i.test(text))
    throw Error("Forbidden debuggable Android APK (AndroidManifest.xml)");
}

export function normalizeApksignerOutput(output) {
  const cleaned = String(output ?? "")
    .replace(/[\u001b\u009b][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g, "")
    .replace(/\r/g, "");
  return cleaned
    .split("\n")
    .map((line) => {
      const match = /^(.*Signer\s+#\d+(?:\s*\([^)]*\))?\s+certificate\s+SHA-256\s+digest\s*:\s*)([a-f\d](?:[\s:.-]*[a-f\d]){63})\s*$/i.exec(line);
      if (!match) return line;
      return `${match[1]}${match[2].replace(/[^a-f\d]/gi, "").toLowerCase()}`;
    })
    .join("\n");
}

function sanitizeDiagnostic(text, limit = 400) {
  const compact = String(text ?? "")
    .replace(/[^\x20-\x7e\n]/g, "")
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean)
    .slice(0, 6)
    .join(" | ");
  return compact.length > limit ? `${compact.slice(0, limit)}...` : compact;
}

export function parseApksignerCertSha256(output) {
  const text = normalizeApksignerOutput(output);
  const matches = [...text.matchAll(/Signer\s+#(\d+)(?:\s*\([^)]*\))?\s+certificate\s+SHA-256\s+digest\s*:\s*([a-f0-9]{64})/gi)];
  if (!matches.length) {
    const preview = sanitizeDiagnostic(text);
    throw Error(
      preview
        ? `Missing signing certificate SHA-256 in apksigner output (${preview})`
        : "Missing signing certificate SHA-256 in apksigner output",
    );
  }
  if (matches.length > 1) throw Error("Unexpected multiple APK signers");
  return matches[0][2].toLowerCase();
}

export function findAndroidTool(name, env = process.env, buildToolsVersion = env.ANDROID_BUILD_TOOLS_VERSION) {
  const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT;
  if (sdk) {
    const btDir = join(sdk, "build-tools");
    const info = lstatSync(btDir, { throwIfNoEntry: false });
    if (info?.isDirectory()) {
      const preferred = typeof buildToolsVersion === "string" ? buildToolsVersion.trim() : "";
      if (preferred) {
        if (!/^\d+(?:\.\d+)*(?:-[a-zA-Z0-9.-]+)?$/.test(preferred)) {
          throw Error(`Invalid Android build-tools version: ${preferred}`);
        }
        const pinned = join(btDir, preferred, name);
        if (lstatSync(pinned, { throwIfNoEntry: false })?.isFile()) return pinned;
        throw Error(`Requested Android build-tools ${preferred} missing tool: ${name}`);
      }
      const parseBt = v => {
        const m = /^(\d+(?:\.\d+)*)(?:-(.+))?$/.exec(v);
        return m ? { nums: m[1].split(".").map(Number), pre: m[2] ?? "" } : null;
      };
      const versions = readdirSync(btDir).sort((a, b) => {
        const pa = parseBt(a), pb = parseBt(b);
        if (pa && pb) {
          if (Boolean(pa.pre) !== Boolean(pb.pre)) return pa.pre ? 1 : -1;
          const len = Math.max(pa.nums.length, pb.nums.length);
          for (let i = 0; i < len; i++) {
            const diff = (pb.nums[i] ?? 0) - (pa.nums[i] ?? 0);
            if (diff !== 0) return diff;
          }
          return pb.pre.localeCompare(pa.pre, undefined, { numeric: true });
        }
        return b.localeCompare(a, undefined, { numeric: true });
      });
      for (const ver of versions) {
        const candidate = join(btDir, ver, name);
        if (lstatSync(candidate, { throwIfNoEntry: false })?.isFile()) return candidate;
      }
    }
  }
  return name;
}

function defaultExec(tool, args, buildToolsVersion) {
  const result = spawnSync(findAndroidTool(tool, process.env, buildToolsVersion), args, {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  const combined = stderr ? `${stdout}\n${stderr}` : stdout;
  if (result.status !== 0) {
    throw Error(combined.trim() || `${tool} exited with status ${result.status}`);
  }
  return tool === "apksigner" ? combined : stdout;
}

export function verifyAndroidApk({
  apkPath, expectedPackage, expectedCertSha256, minVersionCode, requireNativeLibs = false,
  buildToolsVersion, exec = (tool, args) => defaultExec(tool, args, buildToolsVersion),
}) {
  const fullPath = resolve(apkPath);
  const stat = lstatSync(fullPath, { throwIfNoEntry: false });
  if (!stat || !stat.isFile() || !stat.size) throw Error("APK file missing or empty: " + apkPath);
  if (/-debug\.apk$/i.test(fullPath)) throw Error("Forbidden debug APK filename: " + apkPath);

  exec("zipalign", ["-c", "-P", "16", "4", fullPath]);
  const signerOut = exec("apksigner", ["verify", "--verbose", "--print-certs", fullPath]);
  const cert_sha256 = parseApksignerCertSha256(signerOut);
  if (expectedCertSha256) {
    const normalized = expectedCertSha256.trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(normalized)) throw Error("Invalid expected Android cert SHA-256");
    if (cert_sha256 !== normalized)
      throw Error(`Android signing certificate mismatch: expected ${normalized}, got ${cert_sha256}`);
  }

  const badgingOut = exec("aapt2", ["dump", "badging", fullPath]);
  const { package_name, version_code } = parseAapt2Badging(badgingOut);
  const manifestOut = exec("aapt2", ["dump", "xmltree", fullPath, "--file", "AndroidManifest.xml"]);
  assertManifestNotDebuggable(manifestOut);

  if (expectedPackage && package_name !== expectedPackage)
    throw Error(`Android package mismatch: expected ${expectedPackage}, got ${package_name}`);
  if (minVersionCode !== undefined && (!Number.isSafeInteger(minVersionCode) || version_code < minVersionCode))
    throw Error(`Android versionCode ${version_code} is below required minimum ${minVersionCode}`);

  const { soChecked } = inspectApk16kBuffer(readFileSync(fullPath));
  if (requireNativeLibs && !soChecked.length)
    throw Error("Expected at least one 64-bit native library in APK");

  return { package_name, version_code, cert_sha256, so_checked: soChecked.length };
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; }
  catch { return false; }
})();

if (isMain) {
  const str = { type: "string" }, flag = { type: "boolean" };
  const { values } = parseArgs({ options: {
    apk: str, "expected-package": str, "expected-cert-sha256": str,
    "min-version-code": str, "build-tools": str, "require-native-libs": flag, out: str,
  } });
  if (!values.apk) throw Error("Usage: release-android.mjs --apk <file.apk> [--expected-package <pkg>] [--expected-cert-sha256 <hex>] [--min-version-code <n>] [--build-tools <ver>] [--out <meta.json>]");
  const result = verifyAndroidApk({
    apkPath: values.apk,
    expectedPackage: values["expected-package"],
    expectedCertSha256: values["expected-cert-sha256"],
    minVersionCode: values["min-version-code"] ? Number(values["min-version-code"]) : undefined,
    buildToolsVersion: values["build-tools"],
    requireNativeLibs: Boolean(values["require-native-libs"]),
  });
  const payload = {
    package_name: result.package_name,
    version_code: result.version_code,
    cert_sha256: result.cert_sha256,
  };
  if (values.out) writeFileSync(values.out, JSON.stringify(payload, null, 2) + "\n");
  console.log(JSON.stringify(result));
}
