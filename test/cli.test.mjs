import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sessionDir, lastSession, thinks, chooseThinking, describe, shown } from "../lib/cli.mjs";
import { tempDir } from "./temp-dir.mjs";

test("pi's session folder for a working folder", () => {
  assert.equal(sessionDir("/h/pi", "/Users/me/proj"), "/h/pi/sessions/--Users-me-proj--");
});

test("--continue takes the newest session's model and thinking level", () => {
  const dir = tempDir("ab-");
  const line = (o) => JSON.stringify(o) + "\n";
  writeFileSync(join(dir, "old.jsonl"), line({ type: "model_change", provider: "deepseek", modelId: "flash" }));
  writeFileSync(join(dir, "new.jsonl"), line({ type: "session" }) + line({ type: "model_change", provider: "ollama", modelId: "inkling-2-mini:26b-a5b-nvfp4" })
    + line({ type: "thinking_level_change", thinkingLevel: "high" }) + "not json\n");
  utimesSync(join(dir, "old.jsonl"), new Date(1000), new Date(1000));
  const s = lastSession(dir);
  assert.equal(s.model, "ollama/inkling-2-mini:26b-a5b-nvfp4");
  assert.equal(s.thinking, "high");
  assert.equal(lastSession(join(dir, "missing")), null);
  const empty = join(dir, "empty"); mkdirSync(empty);
  assert.equal(lastSession(empty), null);
});

test("thinking: asked, then the session's, the config's, else high for a model that thinks", () => {
  assert.deepEqual(chooseThinking({ asked: "low", session: "high", reasoning: true }), { level: "low", why: "--thinking" });
  assert.equal(chooseThinking({ session: "medium", configured: "off", reasoning: true }).level, "medium");
  assert.equal(chooseThinking({ configured: "off", reasoning: true }).level, "off");
  assert.deepEqual(chooseThinking({ reasoning: true }), { level: "high", why: "the benches' level" });
  assert.equal(chooseThinking({ reasoning: false }).level, null);
});

test("whether a model thinks, and its short description", () => {
  const p = { ollama: { models: [{ id: "ink", reasoning: true, contextWindow: 131072, input: ["text", "image"] }, { id: "plain" }] } };
  assert.equal(thinks(p, "ollama/ink"), true);
  assert.equal(thinks(p, "ollama/plain"), false);
  assert.equal(thinks(p, "other/x"), false);
  assert.equal(describe(p.ollama.models[0]), "128k, thinks, reads images");
  assert.equal(describe(p.ollama.models[1]), "");
});

test("shown: config hide patterns drop bench variants from the list; --all and the default model keep them", () => {
  const list = ["ollama/lfm2.5:8b-a1b", "ollama/lfm2.5:8b-a1b-card", "ollama/hf.co/x/Y:IQ3_S", "deepseek/flash", "deepseek/flash-max"]
    .map((name) => ({ name, m: {} }));
  const hide = ["-card", "hf.co/", "deepseek/flash-"];
  assert.deepEqual(shown(list, { hide }).map((x) => x.name), ["ollama/lfm2.5:8b-a1b", "deepseek/flash"]);
  assert.equal(shown(list, { hide, all: true }).length, 5);
  assert.deepEqual(shown(list, { hide, keep: "ollama/lfm2.5:8b-a1b-card" }).map((x) => x.name),
    ["ollama/lfm2.5:8b-a1b", "ollama/lfm2.5:8b-a1b-card", "deepseek/flash"]);   // your default always shows
  assert.equal(shown(list, {}).length, 5);
});
