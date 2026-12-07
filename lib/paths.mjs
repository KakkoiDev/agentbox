// Extra folders an agent may use, granted by the person (owner, 2026-12-07: agents work in folders they grant; Minimaton
// passes them): --allow PATH (read and write) and --allow-read PATH (read only), repeatable; config "paths": [{"path",
// "access": "rw"|"ro"}]; env AGENTBOX_PATHS (the same JSON). Each is resolved (symlinks too) and checked: never the home
// folder itself or a folder holding it, /, ~/Library, ~/.ssh, ~/.gnupg, ~/.config, ~/.aws or agentbox's own state.
import { existsSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const FORBIDDEN = ["Library", ".ssh", ".gnupg", ".config", ".aws"];
const inside = (p, d) => p === d || p.startsWith(d.endsWith("/") ? d : d + "/");
const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };

/** Why a folder cannot be granted, or null. `p` is already resolved. */
export function refusal(p, { home, state }) {
  const h = real(home), s = state ? real(state) : null;
  if (p === "/") return "the whole disk (/)";
  if (inside(h, p)) return p === h ? "your home folder itself" : "a folder that holds your home folder";
  for (const f of FORBIDDEN) if (inside(p, join(h, f))) return `~/${f} (keys, settings and app data)`;
  if (s && (inside(p, s) || inside(s, p))) return "agentbox's own state";
  return null;
}

/** One list of {path, access} from flags, config and env; resolved, checked, rw winning over ro for the same folder.
 *  Throws an Error naming the folder and why it is refused. */
export function grantedPaths({ allow = [], allowRead = [], config = [], env = "", home, state, cwd = process.cwd() }) {
  let fromEnv = [];
  if (env && env.trim()) {
    try { fromEnv = JSON.parse(env); } catch { throw new Error(`AGENTBOX_PATHS is not JSON: [{"path": "...", "access": "rw"|"ro"}]`); }
  }
  const asked = [
    ...allow.map((path) => ({ path, access: "rw", from: "--allow" })),
    ...allowRead.map((path) => ({ path, access: "ro", from: "--allow-read" })),
    ...(Array.isArray(config) ? config : []).map((x) => ({ ...x, from: "config paths" })),
    ...(Array.isArray(fromEnv) ? fromEnv : []).map((x) => ({ ...x, from: "AGENTBOX_PATHS" })),
  ];
  const out = new Map();
  for (const x of asked) {
    if (!x || typeof x.path !== "string" || !x.path.trim()) throw new Error(`${x?.from ?? "a path"}: each entry needs a "path"`);
    const access = x.access ?? "rw";
    if (!["rw", "ro"].includes(access)) throw new Error(`${x.from} ${x.path}: access is "rw" or "ro", not "${access}"`);
    const abs = resolve(cwd, x.path.replace(/^~(?=$|\/)/, home));
    if (!existsSync(abs)) throw new Error(`${x.from} ${x.path}: no such folder`);
    const p = real(abs);
    if (!statSync(p).isDirectory()) throw new Error(`${x.from} ${x.path}: not a folder`);
    const why = refusal(p, { home, state });
    if (why) throw new Error(`${x.from} ${x.path}: refused, it is ${why}`);
    if (out.get(p) !== "rw") out.set(p, access);
  }
  return [...out].map(([path, access]) => ({ path, access }));
}
