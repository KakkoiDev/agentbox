// The web tools' pure parts (2026-12-10): HTML to text, which addresses web_fetch may reach, how results are shown.
// No Python, so the tools also work inside the Apple Container VM (the old web.py lived in a venv on the Mac only).
import { isIP } from "node:net";

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** A page's readable text: scripts, styles, navigation and footers dropped, one block per line. */
export function htmlToText(html) {
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|svg|nav|footer|head|template)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(br|\/p|\/div|\/h[1-6]|\/li|\/tr|\/section|\/article|\/pre|\/blockquote|\/dt|\/dd)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => e[0] === "#"
      ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
      : ENTITIES[e.toLowerCase()] ?? m)
    .split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
}

/** True for an address on the public internet: never loopback, private, link-local, unique-local or unspecified. */
export function publicAddress(a) {
  const v = isIP(a);
  if (v === 4) {
    const [x, y] = a.split(".").map(Number);
    return !(x === 0 || x === 10 || x === 127 || (x === 169 && y === 254) || (x === 172 && y >= 16 && y <= 31) ||
      (x === 192 && y === 168) || (x === 100 && y >= 64 && y <= 127) || x >= 224);
  }
  if (v === 6) {
    const s = a.toLowerCase();
    if (s.startsWith("::ffff:")) return publicAddress(s.slice(7));
    return !(s === "::" || s === "::1" || /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || s.startsWith("ff"));
  }
  return false;
}

/** SearXNG's results as the model reads them. */
export function formatResults(rows) {
  return rows.length ? rows.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.content ? `\n   ${r.content}` : ""}`).join("\n") : "no results";
}
