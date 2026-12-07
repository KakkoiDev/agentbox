// kits: pre-made solutions first, and the rules for the kind of project (asked for on 2026-12-07: "every time there's a
// feature to be done, you should first look online if someone else did not solve it and get that solution"; "if the
// project is new, or already uses the stack that the harness knows, it should keep on using all those shortcuts ... If
// the project is legacy, it should spend the time to understand the tech and follow the best practices of that project").
//
//   kit_search    a need in words -> the best recipes, UI blocks, starters and pinned libraries of the local kits
//   kit_card      one entry's card (how to use it) and the files to copy
//   prior_art     a need -> the kits' matches, then maintained libraries and projects online (web + GitHub: stars,
//                 licence, last push), so the model takes an existing solution instead of writing one
//   package_info  a package's licence and latest version (PyPI or npm), before adding it as a dependency
//
// And on every start, the rules for this project (lib/stack.mjs: new, on the house stack, or legacy), decided by code.
// Kits: `agentbox kits sync` (lib/kits.mjs). Online tools need the network (agentbox --net; build mode gives it to the
// explore, reuse and plan steps).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { card, search, INDEX } from "../../lib/kits.mjs";
import { detect, policy } from "../../lib/stack.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, "../web/web.py");
const PY = process.env.AGENTBOX_WEB_PYTHON || join(homedir(), ".local/share/agentbox-tools/web-venv/bin/python");
const LIMIT = 12000;

type Result = { content: { type: "text"; text: string }[] };
const text = (s: string): Result => ({ content: [{ type: "text", text: (s.trim() || "(nothing found)").slice(0, LIMIT) }] });

function web(args: string[], signal?: AbortSignal): Promise<any> {
  return new Promise((resolve) => {
    if (!existsSync(PY)) return resolve(null);
    execFile(PY, ["-I", WEB, ...args], { timeout: 60_000, signal, maxBuffer: 8 << 20, encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", HOME: join(homedir(), ".local/share/agentbox-tools"), LANG: "C.UTF-8" } },
      (_e, stdout) => { try { resolve(JSON.parse(stdout)); } catch { resolve(stdout?.trim() ? { error: stdout.trim().slice(0, 300) } : null); } });
  });
}

const noKits = () => !existsSync(INDEX) && text("No kits on this Mac yet: `agentbox kits sync` copies them. Search online with prior_art instead.");
const fmt = (rows: any[]) => rows.map((e, i) => `${i + 1}. ${e.id} [${e.kind}]\n   ${String(e.text).slice(0, 220)}`).join("\n");

export default function kits(pi: any) {
  pi.on("before_agent_start", (event: any, ctx: any) => {
    if (typeof event?.systemPrompt !== "string") return undefined;
    try {
      return { systemPrompt: `${event.systemPrompt}\n\n${policy(detect(ctx?.cwd || process.cwd()))}` };
    } catch {
      return undefined;
    }
  });

  pi.registerTool({
    name: "kit_search", label: "Kits: search",
    description: "Search the local kits (tested recipes, UI blocks, starters, pinned libraries the owner already chose) for a need, in English words (login page, money in cents, retry http, e2e test of a form, kanban, multiplayer room). Use it BEFORE writing a feature; then read the best match with kit_card.",
    promptSnippet: "Find a pre-made, tested solution in the local kits",
    parameters: { type: "object", properties: { need: { type: "string" }, count: { type: "number", description: "1-15, default 8" } }, required: ["need"] },
    async execute(_id: string, p: any): Promise<Result> {
      const m = noKits(); if (m) return m;
      const rows = search(String(p.need), Math.max(1, Math.min(15, Number(p.count) || 8)));
      return text(rows.length ? fmt(rows) + "\n\nRead one with kit_card(id)." : "no kit matches: try other words, or prior_art to search online");
    },
  });

  pi.registerTool({
    name: "kit_card", label: "Kits: card",
    description: "Read a kit entry found by kit_search: how to use it, and the paths of its files to copy into the project (copy, then adapt names and texts; keep its tests).",
    promptSnippet: "Read how to use a kit entry and which files to copy",
    parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    async execute(_id: string, p: any): Promise<Result> {
      const m = noKits(); if (m) return m;
      const c = card(String(p.id));
      if (!c) return text(`no entry ${p.id}: use an id from kit_search`);
      return text(`${c.id} [${c.kind}] from ${c.kit}\nCard: ${c.path ?? "(none)"}\n${c.files?.length ? `Files to copy:\n${c.files.map((f: string) => `- ${f}`).join("\n")}\n` : ""}\n${c.body || c.text}`);
    },
  });

  pi.registerTool({
    name: "prior_art", label: "Prior art: who solved this already",
    description: "Before building a feature, find who already solved it: the local kits first, then maintained libraries and projects online (web search and GitHub, with stars, licence and last push). Take an existing solution when one fits: pull in the library, or copy the kit recipe. Give the need in a few words and the language.",
    promptSnippet: "Find an existing solution (kits, libraries, GitHub) before writing a feature",
    parameters: { type: "object", properties: { need: { type: "string", description: "e.g. 'parse ICS calendar files', 'drag and drop sortable list'" },
      language: { type: "string", description: "python, javascript, go, ... (optional)" } }, required: ["need"] },
    async execute(_id: string, p: any, signal: AbortSignal): Promise<Result> {
      const need = String(p.need), lang = p.language ? String(p.language) : "";
      const local = existsSync(INDEX) ? search(need, 5) : [];
      const [webRows, gh] = await Promise.all([
        web(["search", `${need} ${lang} library`.trim(), "6"], signal),
        web(["github", `${need}${lang ? ` language:${lang}` : ""} archived:false`, "6"], signal),
      ]);
      const parts = [
        `## Local kits\n${local.length ? fmt(local) : "none"}`,
        `## GitHub (most starred)\n${Array.isArray(gh) && gh.length ? gh.map((r: any, i: number) => `${i + 1}. ${r.repo} ★${r.stars} ${r.license ?? "no licence"} pushed ${r.pushed}\n   ${r.description}`).join("\n") : gh?.error ?? "no results (no network?)"}`,
        `## Web\n${Array.isArray(webRows) && webRows.length ? webRows.map((r: any, i: number) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${String(r.snippet ?? "").slice(0, 200)}`).join("\n") : webRows?.error ?? "no results (no network?)"}`,
        "Pick: a kit entry (kit_card) > a maintained library with a permissive licence (package_info to check) > writing it yourself. Say which and why.",
      ];
      return text(parts.join("\n\n"));
    },
  });

  pi.registerTool({
    name: "package_info", label: "Package: licence and version",
    description: "A package's licence, latest version and summary from PyPI or npm, before adding it as a dependency. Fine: MIT, BSD, Apache-2.0, ISC, 0BSD, MPL-2.0; ask the person about anything else.",
    promptSnippet: "Check a package's licence and version before adding it",
    parameters: { type: "object", properties: { ecosystem: { type: "string", enum: ["pypi", "npm"] }, name: { type: "string" } }, required: ["ecosystem", "name"] },
    async execute(_id: string, p: any, signal: AbortSignal): Promise<Result> {
      const r = await web(["package", String(p.ecosystem), String(p.name)], signal);
      return text(r ? JSON.stringify(r, null, 1) : "package lookup unavailable (no network?)");
    },
  });
}
