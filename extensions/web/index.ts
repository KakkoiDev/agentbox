// web: search the web and read pages (asked for on 2026-12-06: the plan step "should include online search when
// possible"; 2026-12-10: search through agentbox's own SearXNG, and no Python so the tools work inside the VM).
//
//   web_search  a query -> titles, URLs, snippets (agentbox's private SearXNG: AGENTBOX_SEARXNG, set by the launcher)
//   web_fetch   a URL -> the page as text, 12k characters at a time (offset for the next part); public addresses only
//
// Both need the session online (agentbox --net); without it they say so. The queries leave this Mac through SearXNG.
import { lookup } from "node:dns/promises";
import { htmlToText, publicAddress, formatResults } from "./web-core.mjs";

const PART = 12000;
const pages = new Map<string, string>();   // fetched pages of this session, for the next parts

type Result = { content: { type: "text"; text: string }[] };
const text = (s: string): Result => ({ content: [{ type: "text", text: s.trim() || "(empty)" }] });
const OFFLINE = "web tools need the network: start agentbox with --net (the session is model-only now)";

async function isPublic(url: URL): Promise<boolean> {
  if (!/^https?:$/.test(url.protocol)) return false;
  try { return (await lookup(url.hostname, { all: true })).every((a) => publicAddress(a.address)); } catch { return false; }
}

async function getPage(url: string, signal: AbortSignal): Promise<string> {
  let u = new URL(url);
  for (let hop = 0; hop < 6; hop++) {   // follow redirects by hand, checking each address
    if (!(await isPublic(u))) return `refused: ${u.href} is not a public http(s) address`;
    const r = await fetch(u, { redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      headers: { "User-Agent": "Mozilla/5.0 (agentbox web_fetch)", Accept: "text/html,text/plain,*/*" } });
    if (r.status >= 300 && r.status < 400 && r.headers.get("location")) { u = new URL(r.headers.get("location")!, u); continue; }
    if (!r.ok) return `web_fetch: ${u.href} answered ${r.status} ${r.statusText}`;
    const body = (await r.text()).slice(0, 4 << 20);
    return (/html/.test(r.headers.get("content-type") ?? "") ? htmlToText(body) : body).slice(0, 400_000);
  }
  return `web_fetch: too many redirects from ${url}`;
}

export default function web(pi: any) {
  pi.registerTool({
    name: "web_search", label: "Web search",
    description: "Search the web. Returns titles, URLs and snippets. Use it for docs, error messages, versions, facts you are not sure of and anything recent; then read the best results with web_fetch.",
    promptSnippet: "Search the web",
    parameters: { type: "object", properties: { query: { type: "string" }, count: { type: "number", description: "How many results, 1-10 (default 6)" } }, required: ["query"] },
    async execute(_id: string, p: any, signal: AbortSignal): Promise<Result> {
      const base = process.env.AGENTBOX_SEARXNG;
      if (process.env.AGENTBOX_WEB_ONLINE !== "1") return text(OFFLINE);
      if (!base) return text("web_search unavailable: agentbox could not start its SearXNG (see the start message); web_fetch still works");
      try {
        const r = await fetch(`${base}/search?${new URLSearchParams({ q: String(p.query), format: "json" })}`,
          { signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) });
        if (!r.ok) return text(`web_search failed: SearXNG answered ${r.status}`);
        const rows = ((await r.json()).results ?? []).slice(0, Math.max(1, Math.min(10, Number(p.count) || 6)));
        return text(formatResults(rows));
      } catch (e: any) { return text(`web_search failed: ${e.message}`); }
    },
  });

  pi.registerTool({
    name: "web_fetch", label: "Web page",
    description: `Read a web page as text, ${PART} characters at a time: call again with offset to read on. Public http(s) URLs only.`,
    promptSnippet: "Read a web page as text",
    parameters: { type: "object", properties: { url: { type: "string" }, offset: { type: "number", description: "Character to start at (default 0)" } }, required: ["url"] },
    async execute(_id: string, p: any, signal: AbortSignal): Promise<Result> {
      if (process.env.AGENTBOX_WEB_ONLINE !== "1") return text(OFFLINE);
      const url = String(p.url);
      if (!pages.has(url)) {
        try { pages.set(url, await getPage(url, signal)); } catch (e: any) { return text(`web_fetch failed: ${e.message}`); }
      }
      const page = pages.get(url)!, at = Math.max(0, Number(p.offset) || 0);
      const part = page.slice(at, at + PART), rest = page.length - at - part.length;
      return text(part + (rest > 0 ? `\n\n[${rest} more characters: web_fetch with offset ${at + part.length}]` : ""));
    },
  });
}
