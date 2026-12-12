// The sandbox profile of an agentbox session: ai-core's macSandboxProfile with this session's folders. Writable: the
// project folder, agentbox's state and the granted read-write folders (--allow, config "paths", AGENTBOX_PATHS);
// readable too: the tools it runs and the granted read-only folders (--allow-read). The secrets (~/.ssh, ~/.aws, gh's
// login...) stay closed whatever is granted; unix sockets stay reachable (the GitHub broker: lib/github-broker.mjs).
import { macSandboxProfile } from "@kakkoidev/ai-core/sandbox";
import { realpathSync } from "node:fs";
import { dirname } from "node:path";

const temporary = path => /^\/(?:private\/)?(?:tmp|var\/folders)(?:\/|$)/.test(path);
const canonical = path => { try { return realpathSync(path); } catch { return path; } };

export function sessionProfile({ home, work, state, readable = [], paths = [], tmp, cache, port = null, net = false }) {
  const writable = [work, state, ...paths.filter((p) => p.access === "rw").map((p) => p.path)];
  const reads = [...readable, ...paths.filter((p) => p.access === "ro").map((p) => p.path)];
  let profile = macSandboxProfile({ home, writable,
    readable: [...readable, ...paths.filter((p) => p.access === "ro").map((p) => p.path)], tmp, cache, port, net });
  // ai-core closes shared temp after granting the workspace. Restore only explicit
  // temporary grants, so disposable projects and child state work without opening /tmp.
  for (const [permission, roots] of [["file-read* file-write*", writable], ["file-read*", reads]]) {
    for (const root of roots.filter(Boolean).map(canonical).filter(temporary)) {
      if (["/tmp","/private/tmp","/var/folders","/private/var/folders"].includes(root))
        throw new Error("grant a specific temporary folder, not the shared temp root");
      profile += `(allow ${permission} (subpath ${JSON.stringify(root)}))\n`;
      // getcwd/realpath also inspect the ancestors without reading their contents.
      for (let parent=dirname(root); temporary(parent); parent=dirname(parent))
        profile += `(allow file-read-metadata (literal ${JSON.stringify(parent)}))\n`;
    }
  }
  return profile;
}
