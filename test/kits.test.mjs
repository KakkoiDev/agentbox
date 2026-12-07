// The kits: a branch per kit (AGENTBOX_KITS_REF) and the pinned libraries' own guides in the index.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const put = (root, files) => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), t); } };
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// KITS_DIR is read when the module loads: point it at a temporary folder first
const KITS = mkdtempSync(join(tmpdir(), "agentbox-kits-"));
process.env.AGENTBOX_KITS_DIR = KITS;
const { sourceOf, sync, buildIndex, search } = await import("../lib/kits.mjs");

test("sourceOf: the branch from the local checkout, else from GitHub, else the checkout's HEAD", () => {
  const code = mkdtempSync(join(tmpdir(), "code-"));
  mkdirSync(join(code, "test-core/.git"), { recursive: true });
  const kit = { name: "test-core", repo: "KakkoiDev/test-core" }, gh = "https://github.com/KakkoiDev/test-core.git";
  assert.deepEqual(sourceOf(kit, { codeDir: code, ref: "", has: () => true }), { src: join(code, "test-core"), ref: null });
  assert.deepEqual(sourceOf(kit, { codeDir: code, ref: "libs", has: (src) => src !== gh }), { src: join(code, "test-core"), ref: "libs" });
  assert.deepEqual(sourceOf(kit, { codeDir: code, ref: "libs", has: (src) => src === gh }), { src: gh, ref: "libs" });
  assert.deepEqual(sourceOf(kit, { codeDir: code, ref: "libs", has: () => false }), { src: join(code, "test-core"), ref: null });
  assert.deepEqual(sourceOf(kit, { codeDir: code, ref: "main", has: () => true }), { src: gh, ref: "main" });   // GitHub's main first
  assert.deepEqual(sourceOf(kit, { codeDir: code, ref: "main", has: () => true, preferLocal: true }), { src: join(code, "test-core"), ref: "main" });
  assert.deepEqual(sourceOf({ name: "jp-core", repo: "KakkoiDev/jp-core" }, { codeDir: code, ref: "", has: () => true }), { src: "https://github.com/KakkoiDev/jp-core.git", ref: null });
});

test("sync with a ref: the branch where the local checkout has it, HEAD elsewhere; the index names the ref", () => {
  const code = mkdtempSync(join(tmpdir(), "code-"));
  const repo = join(code, "pi-local-harness");
  put(repo, { "kit/libraries.json": JSON.stringify({ libraries: [] }), "README.md": "# Pi" });
  git(repo, "init", "-q", "-b", "main"); git(repo, "add", "-A"); git(repo, "commit", "-q", "-m", "main");
  git(repo, "checkout", "-q", "-b", "libs");
  put(repo, { "kit/libraries.json": JSON.stringify({ libraries: [{ name: "ui-sdk", version: "0.1.0-beta.24", license: "Apache-2.0", folder: "vendor/ui-sdk",
    card: "cards/ui-sdk.md", upstream_guides: ["core/skills/ui-sdk/SKILL.md"], guide_folders: ["web/docs/components"] }] }),
    "kit/cards/ui-sdk.md": "# UI SDK for Pi\n\nWeb components and the agent bridge.\n",
    "kit/vendor/ui-sdk/core/skills/ui-sdk/SKILL.md": "---\nname: ui-sdk\n---\n\n# Build with ui-sdk\n\nMake the interface agent-ready with createAgent.\n",
    "kit/vendor/ui-sdk/web/docs/components/date-picker.md": "# Date Picker\n\nPick a date from a calendar popup.\n" });
  git(repo, "add", "-A"); git(repo, "commit", "-q", "-m", "libs"); git(repo, "checkout", "-q", "main");   // the checkout stays on main
  const said = [];
  sync({ log: (s) => said.push(s), codeDir: code, ref: "libs" });
  assert.match(said.find((s) => s.startsWith("pi-local-harness:")), /from ~\/Code, branch libs/);
  assert.match(readFileSync(join(KITS, "pi-local-harness/kit/libraries.json"), "utf8"), /ui-sdk/);
  const index = buildIndex();
  assert.equal(index.kits.find((k) => k.name === "pi-local-harness").ref, "libs");
  const ids = index.entries.map((e) => e.id);
  assert.ok(ids.includes("pi-local-harness/lib/ui-sdk"));
  assert.ok(ids.includes("pi-local-harness/lib/ui-sdk/core/skills/ui-sdk/SKILL"), ids.join(" "));
  assert.ok(ids.includes("pi-local-harness/lib/ui-sdk/web/docs/components/date-picker"));
  assert.equal(search("date picker calendar popup", 1)[0].id, "pi-local-harness/lib/ui-sdk/web/docs/components/date-picker");
  // without the ref: the checkout's HEAD (main), the ref forgotten
  said.length = 0;
  sync({ log: (s) => said.push(s), codeDir: code, ref: "" });
  assert.doesNotMatch(said.find((s) => s.startsWith("pi-local-harness:")), /branch/);
  assert.doesNotMatch(readFileSync(join(KITS, "pi-local-harness/kit/libraries.json"), "utf8"), /ui-sdk/);
  assert.equal(buildIndex().kits.find((k) => k.name === "pi-local-harness").ref, undefined);
});
