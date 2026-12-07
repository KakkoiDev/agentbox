// The kits: tested, pre-made solutions the model takes instead of inventing (owner, 2026-12-07: "have all the pre-made
// solutions directly available so you can just download it"). Each kit is one of the owner's repos with its own
// catalog; this module keeps a copy of each under ~/.local/share/agentbox-kits, builds ONE index of everything in them
// (recipes, UI blocks, starters, pinned libraries) and searches it in English or Japanese.
//
//   agentbox kits sync      copy/refresh every kit (from ~/Code/<kit> when it is there, else a shallow clone from GitHub);
//                           AGENTBOX_KITS_REF=BRANCH takes that branch for each kit that has it (the local checkout's
//                           branch first, else GitHub's), the checkout's HEAD / GitHub's default branch for the others:
//                           a kit's pull request can be built from before it is merged
//   agentbox kits list      the kits, their commit and how many entries each has
//   agentbox kits search Q  the best entries for a need
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";

export const KITS_DIR = process.env.AGENTBOX_KITS_DIR || join(homedir(), ".local/share/agentbox-kits");
export const INDEX = join(KITS_DIR, "index.json");

// name, GitHub repo, what it is for. sub: the folder of the repo that is the kit (Pi WorkStation: its kit/ folder).
export const KITS = [
  { name: "coding-core", repo: "KakkoiDev/coding-core", what: "functional recipes, Python (toolz) and JavaScript (lodash/fp): pipelines, validation, money, state, retries, time" },
  { name: "test-core", repo: "KakkoiDev/test-core", what: "one chosen tool and one copyable recipe per kind of test: pytest, Vitest, Playwright, scenarios" },
  { name: "visual-core", repo: "KakkoiDev/visual-core", what: "UI components (Basecoat), icons, SVG and pixel art generators, game UI" },
  { name: "pi-local-harness", repo: "KakkoiDev/pi-local-harness", sub: "kit", what: "App Blocks (151 UI parts), starters (web FastAPI+htmx, static, tui), pinned libraries (htmx 4, Basecoat, UI SDK web components with the agent bridge), capabilities" },
  { name: "gaming-core", repo: "KakkoiDev/gaming-core", what: "browser games with LittleJS: loop, input, levels, menus, save, multiplayer" },
  { name: "p2p-core", repo: "KakkoiDev/p2p-core", what: "multiplayer for browser apps and games, no build step: one joinRoom()" },
  { name: "link-core", repo: "KakkoiDev/link-core", what: "put a secret in a link, no server: encrypted #fragment, unlock code, QR" },
  { name: "jp-core", repo: "KakkoiDev/jp-core", what: "Japanese content and tooling: readings, kana, JLPT data" },
];

const read = (p) => { try { return readFileSync(p, "utf8"); } catch { return ""; } };
const json = (p) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; } };
const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** Does this repository (a path or a URL) have the branch? */
export function hasBranch(src, branch) {
  try { return !!git(["ls-remote", "--heads", src, `refs/heads/${branch}`], KITS_DIR); } catch { return false; }
}

/** Where to take a kit from: { src, ref } (ref null = the checkout's HEAD or GitHub's default branch). */
export function sourceOf(k, { codeDir, ref, has = hasBranch, preferLocal = false }) {
  const local = join(codeDir, k.name), github = `https://github.com/${k.repo}.git`;
  const here = existsSync(join(local, ".git"));
  if (ref) {
    // GitHub first (2026-12-07): the owner's checkouts sit on old feature branches, and a local "main" can be behind;
    // preferLocal (AGENTBOX_KITS_LOCAL=1) for working offline or on unpushed kit changes
    const order = preferLocal ? [[here, local], [true, github]] : [[true, github], [here, local]];
    for (const [ok, src] of order) if (ok && has(src, ref)) return { src, ref };
  }
  return { src: here ? local : github, ref: null };
}

/** Copy or refresh each kit: each kit's main from GitHub (AGENTBOX_KITS_REF: another branch; AGENTBOX_KITS_LOCAL=1: from the
 * checkouts in ~/Code first), else the local checkout's HEAD (offline). */
export function sync({ log = console.log, codeDir = join(homedir(), "Code"), ref = process.env.AGENTBOX_KITS_REF || "main",
  preferLocal = process.env.AGENTBOX_KITS_LOCAL === "1" } = {}) {
  mkdirSync(KITS_DIR, { recursive: true });
  for (const k of KITS) {
    const dest = join(KITS_DIR, k.name);
    const { src, ref: branch } = sourceOf(k, { codeDir, ref, preferLocal });
    try {
      if (existsSync(join(dest, ".git"))) {
        git(["fetch", "--depth", "1", src, branch ? `refs/heads/${branch}` : "HEAD"], dest);
        git(["reset", "--hard", "FETCH_HEAD"], dest);
      } else {
        git(["clone", "--depth", "1", ...(branch ? ["--branch", branch] : []), src, dest], KITS_DIR);
      }
      writeFileSync(join(dest, ".git", "agentbox-ref"), branch || "");
      log(`${k.name}: ${git(["log", "-1", "--format=%h %cs"], dest)} (from ${src.startsWith("https:") ? "GitHub" : "~/Code"}${branch ? `, branch ${branch}` : ""})`);
    } catch (e) {
      log(`${k.name}: not synced (${String(e.stderr || e.message).trim().split("\n").pop()})`);
    }
  }
  const index = buildIndex();
  log(`index: ${index.entries.length} entries in ${INDEX}`);
  return index;
}

// ------------------------------------------------------------------ the index

function tableRows(md) {   // Markdown table rows: [cells], with the first link found in the row
  return md.split("\n").filter((l) => /^\|/.test(l) && !/^\|\s*-/.test(l)).slice(1)
    .map((l) => ({ cells: l.split("|").slice(1, -1).map((c) => c.trim()), link: (l.match(/\]\(([^)]+)\)/) || [])[1] }));
}

function firstLines(p, n = 6) {
  return read(p).split("\n").filter((l) => l.trim() && !l.startsWith("<!--")).slice(0, n).join(" ").replace(/[#*`|]/g, "").replace(/\s+/g, " ").slice(0, 400);
}

function entriesOf(k, root) {
  const out = [];
  const rel = (f) => relative(KITS_DIR, join(root, f));
  const add = (e) => out.push({ kit: k.name, ...e, card: e.card ? rel(e.card) : undefined, files: (Array.isArray(e.files) ? e.files : []).map(rel) });
  // 1. a JSON catalog of recipes (test-core, gaming-core)
  const cat = json(join(root, "CATALOG.json"));
  for (const r of cat?.recipes || []) {
    const kw = r.keywords ? [].concat(...Object.values(r.keywords)) : [];
    add({ id: `${k.name}/${r.language ? r.language + "/" : ""}${r.name}`, title: r.name, kind: `recipe${r.language ? ` (${r.language}${r.kind ? `, ${r.kind}` : ""})` : ""}`,
      text: [r.purpose, r.tool, kw.join(", ")].filter(Boolean).join(" · "), card: r.card, files: r.files || r.copy });
  }
  // 2. RECIPES.md tables (coding-core, visual-core, gaming-core)
  for (const row of tableRows(read(join(root, "RECIPES.md")))) {
    if (!row.link || /^https?:/.test(row.link)) continue;
    const id = `${k.name}/${basename(row.link).replace(/\.md$/, "")}`;
    if (out.some((e) => e.id === id)) continue;
    add({ id, title: row.cells[0].replace(/\[|\]\([^)]*\)/g, ""), kind: "recipe", text: [row.cells.slice(1).join(" · ").replace(/\[|\]\([^)]*\)/g, ""), firstLines(join(root, row.link), 4)].join(" · "), card: row.link });
  }
  // 3. App Blocks: blocks/<group>/<Name>.md (+ .html)
  const blocks = join(root, "blocks");
  if (existsSync(blocks)) {
    for (const g of readdirSync(blocks)) {
      const gd = join(blocks, g);
      if (!statSync(gd).isDirectory() || g.startsWith("_")) continue;
      for (const f of readdirSync(gd).filter((f) => f.endsWith(".md"))) {
        const name = f.replace(/\.md$/, "");
        add({ id: `${k.name}/blocks/${g}/${name}`, title: `${name} (${g})`, kind: "UI block", text: firstLines(join(gd, f)),
          card: join("blocks", g, f), files: readdirSync(gd).filter((x) => x.startsWith(name + ".") && x.endsWith(".html")).map((x) => join("blocks", g, x)) });
      }
    }
  }
  // 4. starters and pinned libraries (Pi WorkStation's kit)
  const starters = json(join(root, "starters.json"));
  for (const [name, s] of Object.entries(starters || {})) {
    add({ id: `${k.name}/starter/${name}`, title: `${name} starter`, kind: "starter",
      text: `a new ${name} project, tested: ${(s.sample_files || []).concat(s.skeleton || []).slice(0, 12).join(", ")}` });
  }
  for (const l of json(join(root, "libraries.json"))?.libraries || []) {
    add({ id: `${k.name}/lib/${l.name}`, title: `${l.name} ${l.version}`, kind: "pinned library",
      text: [`${l.license}; ${l.main || ""}; ${l.folder || ""}`, l.card ? firstLines(join(root, l.card), 4) : ""].filter(Boolean).join(" · "), card: l.card });
    // the library's own guides, vendored beside it (htmx's skills, UI SDK's skill and docs): found by kit_search too
    const guides = [...(l.upstream_guides || []), ...(l.guide_folders || []).flatMap((d) => {
      try { return readdirSync(join(root, l.folder, d)).filter((f) => f.endsWith(".md")).map((f) => join(d, f)); } catch { return []; }
    })];
    for (const g of new Set(guides)) {
      const file = join(root, l.folder, g);
      if (!existsSync(file)) continue;
      const heading = (read(file).match(/^#\s+(.+)$/m) || [])[1] || basename(g, ".md");
      add({ id: `${k.name}/lib/${l.name}/${g.replace(/\.md$/, "").replace(/^(docs|skills)\//, "")}`, title: `${l.name}: ${heading.trim()}`, kind: "library guide",
        text: firstLines(file, 8), card: join(l.folder, g) });
    }
  }
  // 5. the kit as a whole (its README): always one entry, so a single-purpose kit (link-core, p2p-core) is found
  add({ id: k.name, title: k.name, kind: "kit", text: `${k.what} · ${firstLines(join(root, "README.md"), 8)}`, card: existsSync(join(root, "README.md")) ? "README.md" : undefined });
  return out;
}

export function buildIndex() {
  const entries = [], kits = [];
  for (const k of KITS) {
    const repo = join(KITS_DIR, k.name);
    if (!existsSync(repo)) continue;
    const root = k.sub ? join(repo, k.sub) : repo;
    const e = entriesOf(k, root);
    let commit = "";
    try { commit = git(["log", "-1", "--format=%h %cs"], repo); } catch {}
    const ref = read(join(repo, ".git", "agentbox-ref")).trim();
    kits.push({ name: k.name, commit, ...(ref ? { ref } : {}), entries: e.length, what: k.what });
    entries.push(...e);
  }
  const index = { built: new Date().toISOString(), kits, entries };
  mkdirSync(dirname(INDEX), { recursive: true });
  writeFileSync(INDEX, JSON.stringify(index));
  return index;
}

// ------------------------------------------------------------------ search

const words = (s) => (String(s).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).flatMap((w) =>
  /[぀-ヿ一-鿿]/.test(w) ? [w, ...Array.from({ length: Math.max(0, w.length - 1) }, (_, i) => w.slice(i, i + 2))] : [w]);

export function search(query, n = 8, index = json(INDEX)) {
  if (!index) return [];
  const q = [...new Set(words(query))].filter((w) => w.length > 1 && !STOP.has(w));
  const scored = index.entries.map((e) => {
    const title = words(e.title + " " + e.id), body = words(e.text);
    let s = 0;
    for (const w of q) {
      if (title.some((t) => t === w)) s += 3; else if (title.some((t) => t.startsWith(w) || w.startsWith(t) && t.length > 3)) s += 2;
      if (body.some((t) => t === w)) s += 1; else if (body.some((t) => t.startsWith(w) && w.length > 3)) s += 0.5;
    }
    return { e, s: s / Math.sqrt(1 + body.length / 60) + (e.kind === "kit" ? 0 : 0.01) };
  }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
  return scored.slice(0, n).map((x) => ({ ...x.e, score: Math.round(x.s * 100) / 100 }));
}

const STOP = new Set(["the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "with", "how", "do", "i", "is", "it", "that", "this", "my",
  "add", "make", "want", "need", "use", "using", "app", "page", "some", "from", "by"]);

export function card(id, index = json(INDEX)) {
  const e = index?.entries.find((x) => x.id === id) || index?.entries.find((x) => x.id.endsWith("/" + id));
  if (!e) return null;
  const path = e.card ? join(KITS_DIR, e.card) : null;
  return { ...e, path, body: path ? read(path).slice(0, 20000) : "", files: (e.files || []).map((f) => join(KITS_DIR, f)) };
}
