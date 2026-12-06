// web: search the web and read pages, for a local model (asked for on 2026-12-06: the plan step "should include online
// search when possible"). No API key and no hosted model: web.py runs ddgs (several search engines, scraped) and a plain
// fetch that turns HTML into text; only public http(s) addresses. The queries leave this Mac: switch the part off where
// that is not wanted (sandboxed benches have no network anyway; the tools then say so).
//
//   web_search  a query -> titles, URLs, snippets
//   web_fetch   a URL -> the page as text, 12k characters at a time (offset for the next part)
//
// Python: AGENTBOX_WEB_PYTHON, default ~/.local/share/agentbox-tools/web-venv/bin/python (ddgs, lxml).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PY = process.env.AGENTBOX_WEB_PYTHON || join(homedir(), ".local/share/agentbox-tools/web-venv/bin/python");
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "web.py");
const PART = 12000;
const pages = new Map<string, string>();   // fetched pages of this session, for the next parts

type Result = { content: { type: "text"; text: string }[] };
const text = (s: string): Result => ({ content: [{ type: "text", text: s.trim() || "(empty)" }] });

function py(args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve) => {
    execFile(PY, ["-I", SCRIPT, ...args], { timeout: 60_000, signal, maxBuffer: 16 << 20, encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", HOME: join(homedir(), ".local/share/agentbox-tools"), LANG: "C.UTF-8" } },
      (error, stdout, stderr) => resolve(stdout || (error ? `web tool failed: ${(stderr || error.message).slice(-400)}` : "")));
  });
}

export default function web(pi: any) {
  const missing = () => !existsSync(PY) && text(`web tools unavailable: ${PY} is missing (agentbox doctor says how to install it)`);

  pi.registerTool({
    name: "web_search", label: "Web search",
    description: "Search the web (no key needed). Returns titles, URLs and snippets. Use it for library/API docs, error messages, versions and formats you are not sure of; then read a result with web_fetch.",
    promptSnippet: "Search the web for docs, errors and versions",
    parameters: { type: "object", properties: { query: { type: "string" }, count: { type: "number", description: "How many results, 1-10 (default 6)" } }, required: ["query"] },
    async execute(_id: string, p: any, signal: AbortSignal): Promise<Result> {
      const m = missing(); if (m) return m;
      const out = await py(["search", String(p.query), String(Math.max(1, Math.min(10, Number(p.count) || 6)))], signal);
      try {
        const rows = JSON.parse(out) as { title: string; url: string; snippet: string }[];
        return text(rows.length ? rows.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet ?? ""}`).join("\n") : "no results");
      } catch { return text(out); }
    },
  });

  pi.registerTool({
    name: "web_fetch", label: "Web page",
    description: `Read a web page as text, ${PART} characters at a time: call again with offset to read on. Public http(s) URLs only.`,
    promptSnippet: "Read a web page as text",
    parameters: { type: "object", properties: { url: { type: "string" }, offset: { type: "number", description: "Character to start at (default 0)" } }, required: ["url"] },
    async execute(_id: string, p: any, signal: AbortSignal): Promise<Result> {
      const m = missing(); if (m) return m;
      const url = String(p.url);
      if (!pages.has(url)) pages.set(url, await py(["fetch", url], signal));
      const page = pages.get(url)!, at = Math.max(0, Number(p.offset) || 0);
      const part = page.slice(at, at + PART);
      const rest = page.length - at - part.length;
      return text(part + (rest > 0 ? `\n\n[${rest} more characters: web_fetch with offset ${at + part.length}]` : ""));
    },
  });
}
