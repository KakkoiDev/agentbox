import test from "node:test";
import assert from "node:assert/strict";
import { htmlToText, publicAddress, formatResults } from "../extensions/web/web-core.mjs";
import { settingsYaml, searxngAddress, otherSessions } from "../lib/searxng.mjs";
import { isolatedEnv } from "../lib/apple-container.mjs";

test("htmlToText keeps the words and drops scripts, styles and navigation", () => {
  const html = `<html><head><style>p{color:red}</style><script>alert(1)</script></head><body><nav>Home | About</nav>
    <h1>Python 3.14.2</h1><p>Released&nbsp;on <b>5 Dec</b> &amp; stable.</p><footer>(c) psf</footer></body></html>`;
  assert.equal(htmlToText(html), "Python 3.14.2\nReleased on 5 Dec & stable.");
});

test("publicAddress refuses loopback, private, link-local and the VM network", () => {
  for (const a of ["127.0.0.1", "10.1.2.3", "192.168.64.7", "172.16.0.1", "169.254.1.1", "::1", "fd92::1", "0.0.0.0"]) assert.equal(publicAddress(a), false, a);
  for (const a of ["151.101.0.223", "2a04:4e42::223"]) assert.equal(publicAddress(a), true, a);
});

test("formatResults numbers title, URL and snippet", () => {
  assert.equal(formatResults([{ title: "Download Python", url: "https://python.org/downloads/", content: "Latest: 3.14" }]),
    "1. Download Python\n   https://python.org/downloads/\n   Latest: 3.14");
  assert.equal(formatResults([]), "no results");
});

test("SearXNG settings: JSON on, no limiter, no metrics, the given secret", () => {
  const y = settingsYaml("abc123");
  for (const s of ["formats: [html, json]", "limiter: false", "enable_metrics: false", 'secret_key: "abc123"']) assert.ok(y.includes(s), s);
});

test("searxngAddress reads the running container's address from container ls --format json", () => {
  // the real shape (container 1.7.1): state and networks sit inside "status"
  const ls = JSON.stringify([{ configuration: { id: "agentbox-searxng" }, status: { state: "running", networks: [{ ipv4Address: "192.168.64.7/24" }] } },
    { configuration: { id: "agentbox-1234" }, status: { state: "running", networks: [{ ipv4Address: "192.168.64.9/24" }] } },
    { configuration: { id: "agentbox-old" }, status: { state: "stopped", networks: [] } }]);
  assert.equal(searxngAddress(ls), "192.168.64.7");
  assert.equal(searxngAddress("[]"), null);
  assert.equal(otherSessions(ls), 1);
});

test("the VM gets the search address and nothing else new", () => {
  assert.equal(isolatedEnv({ AGENTBOX_SEARXNG: "http://192.168.64.7:8080" }, {}).AGENTBOX_SEARXNG, "http://192.168.64.7:8080");
  assert.equal(isolatedEnv({ AGENTBOX_SEARXNG: "file:///etc/passwd" }, {}).AGENTBOX_SEARXNG, undefined);
  assert.equal(isolatedEnv({ AGENTBOX_WEB_ONLINE: "1" }, {}).AGENTBOX_WEB_ONLINE, "1");
  assert.equal(isolatedEnv({ AGENTBOX_WEB_ONLINE: "yes; rm" }, {}).AGENTBOX_WEB_ONLINE, undefined);
});
