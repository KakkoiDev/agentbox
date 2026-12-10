// stay-inside: searches stay in the task's folder (agentbox 0.5.4, 2026-12-08).
//
// A rule was not enough. Flint 1.1 on Minimaton's family bench, with "do not search unrelated folders" in its rules,
// still ran find / -maxdepth 6, find / -name '*.xlsx' and ls -laR on the bench's parent folders for "more budget
// files", and was stopped at the 600 s limit with no reply (budget-total, 2026-12-08); before that it grepped the whole
// disk for a calendar token (fr-agenda) and searched / for hidden tests (agentic forth, money-multicurrency). Now a search
// (find, recursive grep/rg, ls -R, tree, du, fd, mdfind, locate; pi's find/grep/ls tools) aimed outside the folder pi
// works in is refused, with a note to answer from what it has. Reading one named file elsewhere is not a search and is
// left to the sandbox. Extra allowed roots: PI_STAY_INSIDE_ROOTS (colon-separated). Off: PI_STAY_INSIDE=off.
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve, sep } from "node:path";

export const reason = root => `[stay-inside] Blocked: that searches outside this task's folder (${root}). Everything ` +
  "this task needs is in that folder and in what you were given; nothing elsewhere on this computer belongs to it, and " +
  "there are no hidden copies, tests or answers to find. Work with what you have and give your answer now; if something " +
  "is really missing, say what in one line.";

// The real path; for a path that does not exist yet, its nearest existing folder's real path plus the rest (on macOS /tmp
// is /private/tmp: a new file under a linked folder must still count as inside it).
const real = p => {
  let head = resolve(p), tail = "";
  for (;;) {
    try { return realpathSync(head) + tail; } catch {}
    const up = resolve(head, "..");
    if (up === head) return resolve(p);
    tail = sep + basename(head) + tail;
    head = up;
  }
};

export function options(env = process.env, cwd = process.cwd()) {
  if ((env.PI_STAY_INSIDE ?? "").trim() === "off") return null;
  const roots = [cwd, ...(env.PI_STAY_INSIDE_ROOTS || "").split(":").filter(Boolean)].map(real);
  return { roots, home: env.HOME || homedir(), cwd };
}

export function inside(path, opts) {
  let p = String(path ?? "").trim().replace(/^["']|["']$/g, "");
  if (!p) return true;
  if (p === "~" || p.startsWith("~/")) p = opts.home + p.slice(1);
  const abs = real(isAbsolute(p) ? p : resolve(opts.cwd, p));
  return opts.roots.some(r => abs === r || abs.startsWith(r.endsWith(sep) ? r : r + sep));
}

const words = s => (s.match(/"[^"]*"|'[^']*'|\S+/g) || []).map(w => w.replace(/^["']|["']$/g, ""));
const WHOLE_DISK = new Set(["mdfind", "locate", "plocate"]);

// The folders a shell command searches; "/" for whole-disk tools.
export function searchRoots(command) {
  const out = [];
  for (const part of String(command).split(/\|\||&&|[;|\n]|\$\(|`/)) {
    let w = words(part.trim());
    while (w.length && (/^\w+=/.test(w[0]) || ["sudo", "command", "nice", "time", "xargs", "exec"].includes(w[0]))) w = w.slice(1);
    if (!w.length) continue;
    const verb = w[0].split("/").pop(), args = w.slice(1);
    const plain = args.filter(a => !a.startsWith("-"));
    if (WHOLE_DISK.has(verb)) {
      const i = args.indexOf("-onlyin");
      out.push(i >= 0 && args[i + 1] ? args[i + 1] : "/");
    } else if (verb === "find") {
      for (const a of args) { if (a.startsWith("-") || a === "(" || a === "!") break; out.push(a); }
      if (!args.length || args[0].startsWith("-")) out.push(".");
    } else if (["grep", "egrep", "fgrep", "rg", "ag", "ack"].includes(verb)) {
      const recursive = verb !== "grep" && verb !== "egrep" && verb !== "fgrep" || args.some(a => /^-[a-zA-Z]*[rR]/.test(a) || a === "--recursive");
      if (!recursive) continue;
      const hasE = args.some(a => a === "-e" || a.startsWith("--regexp") || a === "-f");
      out.push(...(hasE ? plain : plain.slice(1)));
    } else if (verb === "ls" && args.some(a => /^-[a-zA-Z]*R/.test(a))) out.push(...(plain.length ? plain : ["."]));
    else if (["tree", "du", "fd", "fdfind"].includes(verb)) out.push(...(verb.startsWith("fd") ? plain.slice(1) : plain));
  }
  return out;
}

export function blocked(event, opts) {
  const name = event?.toolName, input = event?.input || {};
  if (name === "bash") return searchRoots(input.command || "").filter(p => !inside(p, opts));
  if (["find", "grep", "ls"].includes(name) && input.path) return inside(input.path, opts) ? [] : [input.path];
  return [];
}

// 2026-12-09 (LFM2.5 on agentic-v3): it dropped "<task>/workspace" from its paths and read and wrote one folder up; the
// sandbox refused (ENOENT, "Operation not permitted") and the model concluded it had no permission and gave up (two of
// three tasks). Reads elsewhere stay allowed (granted folders); a failed one outside the folder gets a note on where the
// task's files are.
const MISSING = /ENOENT|EPERM|EACCES|no such file|operation not permitted|permission denied/i;
const FILE_TOOLS = new Set(["read", "write", "edit", "ls", "find", "grep"]);

export function wrongPlace(event, opts) {
  if (!event?.isError) return null;
  const text = (event.content || []).map(c => c?.text || "").join("\n");
  if (!MISSING.test(text)) return null;
  const input = event.input || {};
  let paths = [];
  if (FILE_TOOLS.has(event.toolName)) paths = [input.path ?? input.file_path].filter(Boolean);
  else if (event.toolName === "bash") {
    paths = (String(input.command || "").match(/(?:^|[\s'"=>])(?:\/|~\/)[^\s'"<>|;&)]+/g) || [])
      .map(s => s.replace(/^[\s'"=>]/, "")).filter(p => !p.startsWith("/dev/"));
  }
  const out = paths.filter(p => !inside(p, opts));
  if (!out.length) return null;
  const root = opts.roots[0];
  const here = out.map(p => basename(p)).find(n => n && existsSync(join(root, n)));
  return `[stay-inside] ${out[0]} is outside this task's folder. The task's files are in ${root}` +
    (here ? ` (this one is ${join(root, here)})` : "") + `: use paths relative to that folder, like \`${here || "file.py"}\`.`;
}

export function installStayInside(pi, opts = options()) {
  if (!opts) return;
  let refused = 0;
  pi.on("tool_call", event => {
    const out = blocked(event, opts);
    if (!out.length) return undefined;
    refused++;
    return { block: true, reason: reason(opts.roots[0]) + (refused > 2 ? " This is the " + refused + "th refusal: answer now." : "") };
  });
  pi.on("tool_result", event => {
    const note = wrongPlace(event, opts);
    return note ? { content: [...(event.content || []), { type: "text", text: `\n${note}` }] } : undefined;
  });
}
