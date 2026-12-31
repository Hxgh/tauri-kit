import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

const FORBIDDEN_FILES = new Set([
  "AGENTS.local.md",
  "CLAUDE.local.md",
  ".env",
  ".env.local",
  ".env.production",
]);
const FORBIDDEN_SUFFIXES = [".key", ".p12", ".pfx", ".keystore", ".jks", ".mobileprovision"];
const FORBIDDEN_DIRS = new Set([".pnpm-store", "node_modules", "target"]);
const ALLOWED_SYMLINKS = new Map([
  ["CLAUDE.md", "AGENTS.md"],
  [".claude/skills", "../.agents/skills"],
]);
const BINARY_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".icns", ".pdf", ".woff", ".woff2", ".ttf", ".otf", ".zip", ".gz", ".dmg", ".exe", ".msi", ".apk", ".so", ".dylib", ".dll", ".wasm"]);

// Build sensitive patterns dynamically so this script does not self-match literal regex checks.
const HOME_RE = new RegExp(`(${["/Us", "ers/"].join("")}|${["/ho", "me/"].join("")}|[A-Za-z]:\\\\${["Us", "ers\\\\"].join("")})[A-Za-z0-9._-]+`);
const PRIV_KEY_RE = new RegExp(["-----BE", "GIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRI", "VATE KEY-----"].join(""));
const TOKEN_RE = new RegExp([
  `(?:${["gh", "p_"].join("")}|${["gh", "o_"].join("")}|${["gh", "u_"].join("")}|${["gh", "s_"].join("")})[A-Za-z0-9]{20,}`,
  `${["github_", "pat_"].join("")}[A-Za-z0-9_]{30,}`,
  `${["AK", "IA"].join("")}[0-9A-Z]{16}`,
].join("|"));

function listTreeFiles(rootDir, base = rootDir, out = []) {
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const full = join(base, entry.name);
    if (entry.isDirectory()) {
      if (FORBIDDEN_DIRS.has(entry.name)) {
        out.push({ full, rel: relative(rootDir, full), isDir: true });
        continue;
      }
      listTreeFiles(rootDir, full, out);
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      out.push({ full, rel: relative(rootDir, full), isDir: false });
    }
  }
  return out;
}

function listGitFiles(rootDir) {
  const raw = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: rootDir,
    encoding: "utf8",
  });
  return raw.split("\0").filter(Boolean).map(rel => ({ full: join(rootDir, rel), rel, isDir: false }));
}

const { values } = parseArgs({ options: { tree: { type: "string" } } });
const rootDir = resolve(values.tree ?? process.cwd());
const entries = values.tree ? listTreeFiles(rootDir) : listGitFiles(rootDir);
const problems = [];

for (const entry of entries) {
  const parts = entry.rel.split(/[\\/]/);
  const name = parts.at(-1) ?? "";
  if (entry.isDir || parts.slice(0, -1).some(p => FORBIDDEN_DIRS.has(p))) {
    problems.push(`Forbidden directory included: ${entry.rel}`);
    continue;
  }
  if (FORBIDDEN_FILES.has(name) || FORBIDDEN_SUFFIXES.some(ext => name.toLowerCase().endsWith(ext))) {
    problems.push(`Forbidden file included: ${entry.rel}`);
    continue;
  }
  const info = lstatSync(entry.full, { throwIfNoEntry: false });
  if (!info) continue;
  if (info.isSymbolicLink()) {
    const target = readlinkSync(entry.full).replace(/\\/g, "/").replace(/\/+$/, "");
    if (ALLOWED_SYMLINKS.get(entry.rel.replace(/\\/g, "/")) === target) continue;
    problems.push(`Disallowed symlink included: ${entry.rel}`);
    continue;
  }
  if (!info.isFile()) continue;
  const dot = name.lastIndexOf(".");
  if (dot >= 0 && BINARY_EXT.has(name.slice(dot).toLowerCase())) continue;
  const buf = readFileSync(entry.full);
  if (buf.includes(0)) continue;
  const text = buf.toString("utf8");
  if (HOME_RE.test(text)) problems.push(`Local home directory path found in ${entry.rel}`);
  if (PRIV_KEY_RE.test(text)) problems.push(`Private key header found in ${entry.rel}`);
  if (TOKEN_RE.test(text)) problems.push(`Possible credential token found in ${entry.rel}`);
}

if (problems.length) {
  for (const p of problems) console.error("FAIL:", p);
  process.exit(1);
}
console.log(`OK check-public (${entries.length} entries in ${values.tree ? "tree" : "git"})`);