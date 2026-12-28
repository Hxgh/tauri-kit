import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readdirSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { command, computeMakeLatest, listReleases, parseSemver, verifyRemoteTag } from "./release-meta.mjs";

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
  await release("upload", ...names.map(name => resolve(dir, name)));
  const { assets } = JSON.parse(await release("view", "--json", "assets"));
  verifyUploadedAssets(expected, assets);
  await verifyRemoteTag(tag, sha, repo, ghExec);
  await release("edit", "--draft=false", "--latest=" + make_latest);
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
