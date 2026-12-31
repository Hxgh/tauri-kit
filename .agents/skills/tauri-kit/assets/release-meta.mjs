import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export function parseSemver(raw) {
  const match = typeof raw === "string" &&
    /^[vV]?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))(?:-([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*))?(?:\+([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*))?$/.exec(raw);
  if (!match || match[2]?.split(".").some(id => /^0\d+$/.test(id)))
    throw Error("Invalid SemVer: " + raw);
  return { version: raw.replace(/^[vV]/, ""), core: match[1], prerelease: Boolean(match[2]), build: match[3] ?? "" };
}

export function compareStableSemver(a, b) {
  const parts = value => {
    const parsed = typeof value === "string" ? parseSemver(value) : value;
    if (parsed.prerelease) throw Error("Expected stable version");
    return parsed.core.split(".").map(BigInt);
  };
  const left = parts(a), right = parts(b);
  for (let i = 0; i < 3; i++)
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  return 0;
}

export function computeMakeLatest({ version, tag, prerelease, publishedTags = [] }) {
  const current = parseSemver(version ?? tag);
  if (current.prerelease || prerelease === true || prerelease === "true") return false;
  return publishedTags.every(raw => {
    if (typeof raw !== "string" || !raw.startsWith("v")) return true;
    let other;
    try { other = parseSemver(raw); } catch { return true; }
    return other.prerelease || compareStableSemver(current, other) > 0;
  });
}

// Read only literal fields in the requested TOML table; never infer inherited versions.
function tables(text) {
  return text.split(/(?=^[ \t]*\[)/m).map(block => {
    const [header, ...body] = block.split(/\r?\n/);
    const fields = {};
    for (const line of body) {
      const m = /^\s*(name|version)\s*=\s*(["'])([^"']+)\2\s*(?:#.*)?$/.exec(line);
      if (m) fields[m[1]] = m[3];
    }
    return { header: header.split("#")[0].trim(), ...fields };
  });
}

export function readVersionFromSource(rootDir, spec) {
  const text = readFileSync(resolve(rootDir, spec.path), "utf8");
  let version;
  switch (spec.type) {
    case "cargo_toml": {
      const sections = spec.section ? [spec.section.replace(/^\[|\]$/g, "")] : ["package", "workspace.package"];
      const entries = tables(text);
      for (const section of sections) {
        if (!["package", "workspace.package"].includes(section)) throw Error("Invalid Cargo section");
        version = entries.find(t => t.header === "[" + section + "]")?.version;
        if (version) break;
      }
      break;
    }
    case "cargo_lock": {
      if (!Array.isArray(spec.packages) || !spec.packages.length) throw Error("Missing Cargo.lock packages");
      const entries = tables(text).filter(t => t.header === "[[package]]");
      for (const name of spec.packages) {
        const matches = entries.filter(t => t.name === name);
        if (!matches.length) throw Error("Missing Cargo.lock package: " + name);
        version ??= matches[0].version;
        if (!version || matches.some(t => t.version !== version))
          throw Error("Cargo.lock version mismatch: " + name);
      }
      break;
    }
    case "json": version = JSON.parse(text).version; break;
    case "plist":
      version = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(text)?.[1];
      break;
    default: throw Error("Unknown version source: " + spec.type);
  }
  if (!version || parseSemver(version).version !== version) throw Error("Invalid version in " + spec.path);
  return version;
}

export function command(name, cwd) {
  return args => execFileSync(name, args, {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024,
  });
}

export async function verifyTag(tag, sha, gitExec) {
  parseSemver(tag);
  const commit = await gitExec(["rev-parse", "--verify", "refs/tags/" + tag + "^{commit}"]);
  if (!sha || commit.trim() !== sha) throw Error("Tag does not point to GITHUB_SHA: " + tag);
}

export async function verifyRemoteTag(tag, sha, repo, ghExec) {
  parseSemver(tag);
  if (!sha || !/^[a-f0-9]{40}$/i.test(sha) || !/^[\w.-]+\/[\w.-]+$/.test(repo))
    throw Error("Invalid remote tag check arguments");
  const ref = JSON.parse(await ghExec(["api", "repos/" + repo + "/git/ref/tags/" + encodeURIComponent(tag)]));
  let object = ref?.object;
  for (let hops = 0; hops < 4 && object?.type === "tag"; hops++) {
    if (!/^[a-f0-9]{40}$/i.test(String(object.sha))) throw Error("Invalid remote tag object: " + tag);
    object = JSON.parse(await ghExec(["api", "repos/" + repo + "/git/tags/" + object.sha]))?.object;
  }
  if (object?.type !== "commit" || String(object.sha).toLowerCase() !== sha.toLowerCase())
    throw Error("Remote tag does not point to GITHUB_SHA: " + tag);
}

export async function listReleases(repo, ghExec) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw Error("Invalid repository");
  const pages = JSON.parse(await ghExec(["api", "--paginate", "--slurp", "repos/" + repo + "/releases?per_page=100"]));
  const releases = pages.flat();
  for (const entry of releases)
    if (typeof entry?.tag_name !== "string" || typeof entry.draft !== "boolean" ||
        typeof entry.prerelease !== "boolean") throw Error("Invalid release list");
  return releases;
}

export async function resolveReleaseMeta({
  config, rootDir = process.cwd(), env = process.env, gitExec = command("git", rootDir),
  listPublishedTags,
}) {
  const pushTag = env.GITHUB_EVENT_NAME === "push" &&
    (env.GITHUB_REF_TYPE === "tag" || env.GITHUB_REF?.startsWith("refs/tags/"));
  const publish_release = Boolean(pushTag || env.PUBLISH_RELEASE === "true");
  let tag = pushTag ? env.GITHUB_REF_NAME || env.GITHUB_REF.slice(10) : env.INPUT_TAG;
  if (!tag) {
    if (publish_release) throw Error("Explicit release tag required");
    const base = readVersionFromSource(rootDir, config.versionFiles[0]);
    tag = "v" + parseSemver(base).core + "-build." + (env.GITHUB_RUN_NUMBER || "0");
  }
  const { version, core, prerelease } = parseSemver(tag);
  let make_latest = false;
  if (publish_release) {
    await verifyTag(tag, env.GITHUB_SHA, gitExec);
    if (!config.versionFiles?.length) throw Error("Missing versionFiles");
    for (const spec of config.versionFiles) {
      const source = readVersionFromSource(rootDir, spec);
      const ok = prerelease ? (source === version || source === core) : (source === core);
      if (!ok) {
        const expected = prerelease ? `${version} or ${core}` : core;
        throw Error("Version mismatch: " + spec.path + " = " + source + ", expected " + expected);
      }
    }
    if (!prerelease) {
      const publishedTags = listPublishedTags ? await listPublishedTags() :
        (await gitExec(["tag", "-l", "v*"])).split(/\r?\n/).filter(t => t && t !== tag);
      make_latest = computeMakeLatest({ version, tag, prerelease, publishedTags });
    }
  }
  if (typeof config.slug !== "string" || !/^[a-zA-Z0-9][\w.-]*$/.test(config.slug))
    throw Error("Invalid slug");
  return { tag, version, bundle_version: prerelease ? "" : core, prerelease, repo: config.slug, publish_release, make_latest };
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; }
  catch { return false; }
})();

if (isMain) {
  const { values } = parseArgs({ options: { config: { type: "string" } } });
  const path = resolve(values.config);
  const meta = await resolveReleaseMeta({
    config: JSON.parse(readFileSync(path, "utf8")), rootDir: dirname(path),
    listPublishedTags: process.env.GH_TOKEN ? async () =>
      (await listReleases(process.env.GITHUB_REPOSITORY, command("gh")))
        .filter(r => !r.draft && !r.prerelease).map(r => r.tag_name) : undefined,
  });
  if (process.env.GITHUB_OUTPUT)
    for (const [key, value] of Object.entries(meta))
      appendFileSync(process.env.GITHUB_OUTPUT, key + "=" + value + "\n");
  else console.log(JSON.stringify(meta));
}
