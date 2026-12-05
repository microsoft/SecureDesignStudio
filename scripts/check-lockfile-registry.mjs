// Keeps both lockfiles on public npm registry URLs (issue #67).
//
// npm downloads each package from the URL saved in the lockfile. It swaps in
// the user's configured registry only when that URL is on registry.npmjs.org
// (npm's default `replace-registry-host=npmjs`). So with public URLs saved:
//   - a maintainer whose npm `registry` points at an internal feed or mirror
//     still installs only from that feed, without reaching the internet;
//   - everyone else installs from the public registry.
// A lockfile written through another feed saves that feed's URLs instead.
// npm never redirects those, so every install goes straight to that host:
// it times out on networks that allow only npmjs or their own mirror, and
// elsewhere it bypasses the organization's registry.
//
//   npm run check:lockfiles   fail if any URL is not on the public registry
//   npm run fix:lockfiles     rewrite feed tarball URLs to the public registry
//
// The About dialog's dependency notices repeat each lockfile URL as
// `sourceUrl`, and a runtime test keeps the two equal, so both are covered.
// The fix changes URLs only. The integrity hashes stay, so `npm ci` still
// rejects any tarball that differs from the one locked.
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const LOCKFILES = ["package-lock.json", "api/package-lock.json"];
const NOTICES = "src/data/runtimeDependencyNotices.json";
const PUBLIC_REGISTRY = "https://registry.npmjs.org/";
const fix = process.argv.includes("--fix");

// Print only the host, so a URL carrying a token is not echoed into CI logs.
function hostOf(url) {
  try { return new URL(url).host || "(no host)"; } catch { return "(not a URL)"; }
}

// Registry tarball URLs end in `/<name>/-/<file>.tgz` on every npm-compatible
// feed. Anything else (git, file, other hosts' layouts) is left for a person.
function publicUrl(path, entry) {
  let url;
  try { url = new URL(entry.resolved); } catch { return undefined; }
  const marker = url.pathname.lastIndexOf("/-/");
  if (marker < 0 || !url.pathname.endsWith(".tgz")) return undefined;
  const name = entry.name ?? path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
  if (!name) return undefined;
  return `${PUBLIC_REGISTRY}${name}/-/${url.pathname.slice(marker + 3)}`;
}

const problems = [];
const rewrites = new Map();
let fixed = 0;
for (const lockfile of LOCKFILES) {
  const file = resolve(lockfile);
  const original = await readFile(file, "utf8");
  let text = original;
  const { packages = {} } = JSON.parse(original);
  for (const [path, entry] of Object.entries(packages)) {
    // Entries without `resolved` are the root package, links and bundled
    // dependencies; npm does not download them.
    if (typeof entry.resolved !== "string" || entry.resolved.startsWith(PUBLIC_REGISTRY)) continue;
    const replacement = fix ? publicUrl(path, entry) : undefined;
    if (replacement) {
      // The same tarball can be locked at two install paths; rewrite each.
      text = text.split(JSON.stringify(entry.resolved)).join(JSON.stringify(replacement));
      rewrites.set(entry.resolved, replacement);
      fixed += 1;
    } else {
      problems.push(`${lockfile}: ${path || "(root)"} resolves from ${hostOf(entry.resolved)}`);
    }
  }
  if (text !== original) await writeFile(file, text, "utf8");
}

{
  const file = resolve(NOTICES);
  const original = await readFile(file, "utf8");
  let text = original;
  for (const pkg of JSON.parse(original).packages ?? []) {
    if (typeof pkg.sourceUrl !== "string" || pkg.sourceUrl.startsWith(PUBLIC_REGISTRY)) continue;
    const replacement = fix
      ? rewrites.get(pkg.sourceUrl) ?? publicUrl("", { resolved: pkg.sourceUrl, name: pkg.name })
      : undefined;
    if (replacement) { text = text.split(JSON.stringify(pkg.sourceUrl)).join(JSON.stringify(replacement)); fixed += 1; }
    else problems.push(`${NOTICES}: ${pkg.name}@${pkg.version} source resolves from ${hostOf(pkg.sourceUrl)}`);
  }
  if (text !== original) await writeFile(file, text, "utf8");
}

if (fix && fixed) console.log(`Rewrote ${fixed} URL(s) to ${PUBLIC_REGISTRY}. Run \`npm ci\` to verify the integrity hashes.`);
if (problems.length) {
  console.error(`Lockfiles must resolve every package from ${PUBLIC_REGISTRY}:`);
  for (const problem of problems) console.error(`  ${problem}`);
  if (!fix) console.error("Run `npm run fix:lockfiles` to rewrite registry tarball URLs; your configured registry is still used for installs.");
  process.exit(1);
}
if (!fix || !fixed) console.log(`Lockfiles resolve every package from ${PUBLIC_REGISTRY}.`);
