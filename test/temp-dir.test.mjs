import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

test("tempDir's folder is gone once the process that made it exits", () => {
  const r = spawnSync(process.execPath, ["--input-type=module", "-e",
    `import { tempDir } from ${JSON.stringify(new URL("./temp-dir.mjs", import.meta.url).href)}; import { writeFileSync } from "node:fs";
     const d = tempDir("agentbox-tempdir-test-"); writeFileSync(d + "/f", "x"); console.log(d);`], { encoding: "utf8" });
  const d = r.stdout.trim();
  assert.ok(d.includes("agentbox-tempdir-test-"), r.stderr);
  assert.equal(existsSync(d), false);
});
