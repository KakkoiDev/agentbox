// The sandbox profile of an agentbox session: ai-core's macSandboxProfile with this session's folders. Writable: the
// project folder, agentbox's state and the granted read-write folders (--allow, config "paths", AGENTBOX_PATHS);
// readable too: the tools it runs and the granted read-only folders (--allow-read). The secrets (~/.ssh, ~/.aws, gh's
// login...) stay closed whatever is granted; unix sockets stay reachable (the GitHub broker: lib/github-broker.mjs).
import { macSandboxProfile } from "@kakkoidev/ai-core/sandbox";

export function sessionProfile({ home, work, state, readable = [], paths = [], tmp, cache, port = null, net = false }) {
  return macSandboxProfile({ home, writable: [work, state, ...paths.filter((p) => p.access === "rw").map((p) => p.path)],
    readable: [...readable, ...paths.filter((p) => p.access === "ro").map((p) => p.path)], tmp, cache, port, net });
}
