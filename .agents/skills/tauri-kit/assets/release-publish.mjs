import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { command, computeMakeLatest, listReleases, parseSemver, verifyTag } from "./release-meta.mjs";

function assetNames(dir) {
  const files = readdirSync(dir).sort();
  for (const name of files) {
    const stat = lstatSync(resolve(dir, name));
    if (!stat.isFile() || !stat.size || /-debug\.apk$/i.test(name))
      throw Error("Invalid release file: " + name);
  }
  for (const required of ["release-notes.md", "SHA256SUMS.txt", "latest.json"])
    if (!files.includes(required)) throw Error("Missing " + required);
  return files.filter(name => name !== "release-notes.md");
}

export function verifyUploadedAssets(expected, uploaded) {
  const actual = uploaded.map(asset => asset.name).sort();
  if (uploaded.some(asset => asset.state !== "uploaded") ||
      JSON.stringify(actual) !== JSON.stringify([...expected].sort()))
    throw Error("Uploaded asset count, state or names mismatch");
}

export async function publishRelease({
  tag, version = parseSemver(tag).version, repo = process.env.GITHUB_REPOSITORY,
  sha = process.env.GITHUB_SHA, dir, ghExec = command("gh"), gitExec = command("git"),
}) {
  const parsed = parseSemver(tag);
  if (parsed.version !== version || !/^[\w.-]+\/[\w.-]+$/.test(repo))
    throw Error("Invalid release repository or version");
  await verifyTag(tag, sha, gitExec);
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
  const names = assetNames(dir);
  const release = (action, ...args) => ghExec(["release", action, tag, "--repo", repo, ...args]);
  await release("create", "--draft", "--verify-tag", "--title", tag,
    "--notes-file", resolve(dir, "release-notes.md"), "--prerelease=" + parsed.prerelease);
  await release("upload", ...names.map(name => resolve(dir, name)));
  const { assets } = JSON.parse(await release("view", "--json", "assets"));
  verifyUploadedAssets(names, assets);
  await verifyTag(tag, sha, gitExec);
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
