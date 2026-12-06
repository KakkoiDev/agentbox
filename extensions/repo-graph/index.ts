// repo-graph: a code graph of the project for the model (asked for on 2026-12-06: "add repo mapping tools like
// graphiphite" - graphify, https://github.com/Graphify-Labs/graphify, Apache-2.0). graphify parses the code with
// tree-sitter (no LLM, no network: we run it with an empty environment, so it never finds an API key) into a graph of
// files, classes and functions with their calls, imports and containment; these tools query it:
//
//   code_explain  a symbol: where it is defined, what calls it, what it calls, what contains it
//   code_query    a question in words: the matching part of the graph (nodes with file:line, their edges)
//   code_path     how A reaches B (a chain of calls/imports)
//
// The graph lives outside the project (AGENTBOX_GRAPH_DIR, default ~/.cache/agentbox/graphs/<project hash>), built on the
// first call (a few seconds for a small repo, about a minute for React) and brought up to date (incremental) on the next
// call after the model edits or writes a file. graphify itself: AGENTBOX_GRAPHIFY, default
// ~/.local/share/agentbox-tools/graphify-venv/bin/graphify (agentbox doctor says how to install it).
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const TOOLS = join(homedir(), ".local/share/agentbox-tools");
const GRAPHIFY = process.env.AGENTBOX_GRAPHIFY || join(TOOLS, "graphify-venv/bin/graphify");
const LIMIT = 12000;   // characters of output the model gets

type Result = { content: { type: "text"; text: string }[]; details?: unknown };

function graphDir(cwd: string): string {
  return process.env.AGENTBOX_GRAPH_DIR || join(homedir(), ".cache/agentbox/graphs", createHash("sha256").update(cwd).digest("hex").slice(0, 16));
}

function run(args: string[], cwd: string, signal?: AbortSignal, timeout = 600_000): Promise<{ out: string; ok: boolean }> {
  const out = graphDir(cwd);
  mkdirSync(out, { recursive: true });
  const home = join(TOOLS, "graphify-home");   // graphify refreshes skill copies under HOME: keep it away from the real one
  mkdirSync(home, { recursive: true });
  return new Promise((resolve) => {
    execFile(GRAPHIFY, args, { cwd, timeout, signal, maxBuffer: 32 << 20, encoding: "utf8",
      env: { HOME: home, PATH: "/usr/bin:/bin", GRAPHIFY_OUT: out, LANG: "C.UTF-8" } },
      (error, stdout, stderr) => resolve({ out: (stdout || "") + (error ? `\n${stderr || error.message}` : ""), ok: !error }));
  });
}

const clip = (s: string) => s.length > LIMIT ? s.slice(0, LIMIT) + `\n[... ${s.length - LIMIT} more characters: ask about a narrower symbol]` : s;
const text = (s: string, details?: unknown): Result => ({ content: [{ type: "text", text: clip(s.trim() || "(nothing found)") }], details });

export default function repoGraph(pi: any) {
  let stale = true;   // the graph may not match the files: (re)build before the next query

  async function ready(cwd: string, signal?: AbortSignal): Promise<string | null> {
    if (!existsSync(GRAPHIFY)) return `repo graph unavailable: graphify is not installed (${GRAPHIFY}); use grep and find instead`;
    if (!stale && existsSync(join(graphDir(cwd), "graph.json"))) return null;
    const r = await run(["update", ".", "--no-cluster", "--force"], cwd, signal);
    if (!existsSync(join(graphDir(cwd), "graph.json"))) return `repo graph could not be built:\n${r.out.slice(-1500)}`;
    stale = false;
    return null;
  }

  pi.on("tool_result", (event: any) => {   // the model changed files: rebuild before the next graph query
    if (["edit", "write", "bash"].includes(event?.toolName)) stale = true;
  });

  const tool = (name: string, label: string, description: string, parameters: object, args: (p: any) => string[]) =>
    pi.registerTool({
      name, label, description, parameters,
      promptSnippet: description,
      async execute(_id: string, params: any, signal: AbortSignal, _onUpdate: unknown, ctx: any): Promise<Result> {
        const cwd = ctx?.cwd || process.cwd();
        const problem = await ready(cwd, signal);
        if (problem) return text(problem);
        const r = await run([...args(params), "--graph", join(graphDir(cwd), "graph.json")], cwd, signal, 120_000);
        return text(r.out, { tool: name });
      },
    });

  tool("code_explain", "Code: explain symbol",
    "Code graph of this repository: where a function, class or file is defined (file:line) and its connections: what calls it, what it calls, what imports or contains it. Faster and more complete than grep for 'who calls X'. Give the exact name, e.g. scheduleUpdateOnFiber or checkout_complete.",
    { type: "object", properties: { symbol: { type: "string", description: "A function, class, method or file name" },
      all: { type: "boolean", description: "List every connection, not only the 20 most connected" } }, required: ["symbol"] },
    (p) => ["explain", String(p.symbol), ...(p.all ? ["--all"] : [])]);

  tool("code_query", "Code: search graph",
    "Code graph of this repository: answer a question in words (e.g. 'where are refunds computed', 'what handles checkout completion') with the matching functions, classes and files (file:line) and how they connect. Use it to find where to start reading in a big repository.",
    { type: "object", properties: { question: { type: "string" } }, required: ["question"] },
    (p) => ["query", String(p.question)]);

  tool("code_path", "Code: path between symbols",
    "Code graph of this repository: the chain of calls/imports from one symbol to another (how A reaches B), each step with file:line.",
    { type: "object", properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"] },
    (p) => ["path", String(p.from), String(p.to), "--undirected"]);
}
