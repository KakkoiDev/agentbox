// A temp folder for a test, removed when the test process exits. 2026-12-11: the tests' mkdtemp folders were never
// removed: 4,465 of them (9.3 GB) piled up in /tmp, and agentbench's sandbox profile, which closes each one, outgrew
// sandbox-exec's 64 KB limit.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const made = [];
process.on("exit", () => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch {} });

export function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}
