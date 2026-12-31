import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { command, computeMakeLatest, listReleases, parseSemver, verifyRemoteTag } from "./release-meta.mjs";

function verifyManifestConsistency(dir, expected) {
  const sumLines = readFileSync(resolve(dir, "SHA256SUMS.txt"), "utf8").trimEnd().split(/\r?\n/).filter(Boolean);
  const sums = new Map();
  for (const line of sumLines) {
    const match = /^([a-f0-9]{64})  ([a-zA-Z0-9][\w.+-]*)$/i.exec(line);
    if (!match || sums.has(match[2])) throw Error("Invalid SHA256SUMS.txt line: " + line);
    const want = expected.get(match[2]);
    if (!want || want.digest !== "sha256:" + match[1].toLowerCase())
      throw Error("SHA256SUMS.txt mismatch for " + match[2]);
    sums.set(match[2], match[1].toLowerCase());
  }
  const manifest = JSON.parse(readFileSync(resolve(dir, "latest.json"), "utf8"));
  if (!manifest || typeof manifest !== "object" || !manifest.platforms || typeof manifest.platforms !== "object")
    throw Error("Invalid latest.json manifest");
  for (const group of [manifest.platforms, manifest.android ?? {}]) {
    for (const [key, entry] of Object.entries(group)) {
      const name = String(entry?.url ?? "").split("/").at(-1);
      const want = expected.get(name);
      if (!want || !sums.has(name) || entry.size !== want.size ||
          "sha256:" + String(entry.sha256 ?? "").toLowerCase() !== want.digest)
        throw Error("latest.json mismatch for " + key);
    }
  }
}

async function collectAssets(dir) {
  const files = readdirSync(dir).sort();
  for (const name of files) {
    const stat = lstatSync(resolve(dir, name));
    if (!stat.isFile() || !stat.size || /-debug\.apk$/i.test(name))
      throw Error("Invalid release file: " + name);
  }
  for (const required of ["release-notes.md", "SHA256SUMS.txt", "latest.json"])
    if (!files.includes(required)) throw Error("Missing " + required);
  const uploadNames = files.filter(name => name !== "release-notes.md");
  const expected = new Map();
  for (const name of uploadNames) {
    const sha = createHash("sha256");
    let size = 0;
    for await (const chunk of createReadStream(resolve(dir, name))) {
      sha.update(chunk);
      size += chunk.length;
    }
    expected.set(name, { size, digest: "sha256:" + sha.digest("hex") });
  }
  verifyManifestConsistency(dir, expected);
  return { names: uploadNames, expected };
}

export function verifyUploadedAssets(expected, uploaded) {
  const expectedMap = expected instanceof Map
    ? expected
    : new Map(expected.map(item => typeof item === "string" ? [item, null] : [item.name, item]));
  const expectedNames = [...expectedMap.keys()].sort();
  const actualNames = uploaded.map(asset => asset.name).sort();
  if (JSON.stringify(actualNames) !== JSON.stringify(expectedNames))
    throw Error("Uploaded asset count, state or names mismatch");
  for (const asset of uploaded) {
    if (asset.state !== "uploaded")
      throw Error("Uploaded asset count, state or names mismatch");
    const want = expectedMap.get(asset.name);
    if (!want) continue;
    if (asset.size !== want.size)
      throw Error(`Uploaded asset size mismatch for ${asset.name}: expected ${want.size}, got ${asset.size}`);
    if (String(asset.digest ?? "").toLowerCase() !== want.digest.toLowerCase())
      throw Error(`Uploaded asset digest mismatch for ${asset.name}: expected ${want.digest}, got ${asset.digest}`);
  }
}

export async function publishRelease({
  tag, version = parseSemver(tag).version, repo = process.env.GITHUB_REPOSITORY,
  sha = process.env.GITHUB_SHA, dir, ghExec = command("gh"),
}) {
  const parsed = parseSemver(tag);
  if (parsed.version !== version || !/^[\w.-]+\/[\w.-]+$/.test(repo))
    throw Error("Invalid release repository or version");
  await verifyRemoteTag(tag, sha, repo, ghExec);
  const endpoint = "repos/" + repo + "/releases";
  // Only trust an HTTP status line from gh api --include, never generic "not found" text.
  let missing = false;
  try {
    await ghExec(["api", "--include", endpoint + "/tags/" + encodeURIComponent(tag)]);
  } catch (error) {
    if (error.statusCode !== 404 && !/^HTTP\/[\d.]+ 404(?:\s|$)/.test(String(error.stdout)))
      throw error;
    missing = true;
  }
  if (!missing) throw Error("Release already exists: " + tag);

  // The tag endpoint can hide drafts. List with the write token before creating anything.
  const releases = await listReleases(repo, ghExec);
  if (releases.some(r => r.tag_name === tag)) throw Error("Release or draft already exists: " + tag);
  const publishedTags = releases.filter(r => !r.draft && !r.prerelease).map(r => r.tag_name);
  const make_latest = computeMakeLatest({ version, tag, prerelease: parsed.prerelease, publishedTags });
  const { names, expected } = await collectAssets(dir);
  const release = (action, ...args) => ghExec(["release", action, tag, "--repo", repo, ...args]);
  await release("create", "--draft", "--verify-tag", "--title", tag,
    "--notes-file", resolve(dir, "release-notes.md"), "--prerelease=" + parsed.prerelease);
  try {
    await release("upload", ...names.map(name => resolve(dir, name)));
    const { assets } = JSON.parse(await release("view", "--json", "assets"));
    verifyUploadedAssets(expected, assets);
    await verifyRemoteTag(tag, sha, repo, ghExec);
    await release("edit", "--draft=false", "--latest=" + make_latest);
  } catch (error) {
    const cleanup = `gh release delete ${tag} --repo ${repo} --yes`;
    const msg = error instanceof Error ? error.message : String(error);
    throw Error(`${msg} (draft ${tag} may remain; clean up with: ${cleanup})`, { cause: error });
  }
  return { tag, make_latest, assets: names };
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; }
  catch { return false; }
})();

if (isMain) {
  const str = { type: "string" };
  const { values } = parseArgs({ options: { tag: str, version: str, dir: str, repo: str } });
  console.log(JSON.stringify(await publishRelease(values)));
}
