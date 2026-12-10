// Granted folders (--allow, --allow-read, config "paths", AGENTBOX_PATHS) and the sandbox profile they make.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { grantedPaths } from "../lib/paths.mjs";
import { sessionProfile } from "../lib/sandbox.mjs";
import { tempDir } from "./temp-dir.mjs";

function home() {
  const h = realpathSync(tempDir("home-"));
  for (const d of ["Code/app", "Code/docs", "Library/Keychains", ".ssh", ".config/gh", ".aws", ".gnupg", ".local/share/agentbox/tmp"]) mkdirSync(join(h, d), { recursive: true });
  writeFileSync(join(h, "Code/file.txt"), "x");
  return { h, state: join(h, ".local/share/agentbox") };
}

test("granted folders: flags, config and env, resolved (~, relative, symlinks); rw wins over ro", () => {
  const { h, state } = home();
  symlinkSync(join(h, "Code/docs"), join(h, "docs-link"));
  const p = grantedPaths({ allow: ["~/Code/app"], allowRead: ["docs-link", "~/Code/app"], config: [{ path: join(h, "Code/docs"), access: "rw" }],
    env: JSON.stringify([{ path: "~/Code", access: "ro" }]), home: h, state, cwd: h });
  assert.deepEqual(p, [{ path: join(h, "Code/app"), access: "rw" }, { path: join(h, "Code/docs"), access: "rw" }, { path: join(h, "Code"), access: "ro" }]);
  assert.deepEqual(grantedPaths({ home: h, state }), []);
});

test("granted folders: the home folder, /, ~/Library, keys, ~/.config and agentbox's state are refused", () => {
  const { h, state } = home();
  const refused = (x, re) => assert.throws(() => grantedPaths({ allow: [x], home: h, state, cwd: h }), re);
  refused(h, /your home folder itself/);
  refused("/", /the whole disk/);
  refused(join(h, ".."), /holds your home folder/);
  refused("~/Library/Keychains", /~\/Library/);
  refused("~/.ssh", /~\/\.ssh/);
  refused("~/.gnupg", /~\/\.gnupg/);
  refused("~/.config/gh", /~\/\.config/);
  refused("~/.aws", /~\/\.aws/);
  refused("~/.local/share/agentbox/tmp", /agentbox's own state/);
  refused("~/.local/share", /agentbox's own state/);
  refused("~/nope", /no such folder/);
  refused("~/Code/file.txt", /not a folder/);
  // a symlink into a refused place is refused where it leads
  symlinkSync(join(h, ".ssh"), join(h, "Code/innocent"));
  refused("~/Code/innocent", /~\/\.ssh/);
  assert.throws(() => grantedPaths({ allowRead: ["~/.aws"], home: h, state }), /--allow-read ~\/\.aws: refused/);
  assert.throws(() => grantedPaths({ env: "{not json", home: h, state }), /AGENTBOX_PATHS is not JSON/);
  assert.throws(() => grantedPaths({ config: [{ path: join(h, "Code"), access: "rwx" }], home: h, state }), /"rw" or "ro"/);
});

test("the session's sandbox profile: rw folders writable and readable, ro folders readable only, secrets still closed", () => {
  const { h, state } = home();
  const prof = sessionProfile({ home: h, work: join(h, "Code/app"), state, readable: ["/opt/pi"], tmp: join(state, "tmp/1"), cache: "/var/cache",
    paths: [{ path: join(h, "Code/docs"), access: "rw" }, { path: join(h, "Code"), access: "ro" }] });
  const section = (start, end) => prof.slice(prof.indexOf(start), prof.indexOf(end, prof.indexOf(start)));
  const writable = section("(allow file-write*", "\n\n");
  const readable = section("(allow file-read*", ")\n(allow file-read-metadata");
  assert.match(writable, new RegExp(`subpath "${join(h, "Code/app")}"`));
  assert.match(writable, new RegExp(`subpath "${join(h, "Code/docs")}"`));
  assert.doesNotMatch(writable, new RegExp(`subpath "${join(h, "Code")}"\\)`));
  assert.match(readable, new RegExp(`subpath "${join(h, "Code")}"`));
  assert.match(readable, /subpath "\/opt\/pi"/);
  // the secrets are denied after the grants (the last matching rule wins), and unix sockets stay reachable (the broker)
  assert.ok(prof.lastIndexOf(`subpath "${h}/.ssh"`) > prof.indexOf(`subpath "${join(h, "Code")}"`));
  assert.match(prof, /\(allow network-outbound \(remote unix-socket\)/);
});
