// Private local research traces. JSONL is intentionally append-only and portable.
// Never dump process.env, authentication headers, or credential-like fields.
import { randomUUID, createHash } from "node:crypto";
import { mkdirSync, lstatSync, chmodSync, openSync, writeSync, closeSync, fsyncSync, constants } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

export const TRACE_SCHEMA = 1;
export const TRACE_KEY = Symbol.for("agentbox.trace.v1");
const ID = /^[a-f0-9-]{36}$/i;
const SECRET_KEY = /^(authorization|proxy-authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|token|password|passwd|secret|client[-_]?secret|cookie|set-cookie|private[-_]?key|headers)$/i;

export function traceMode(value = "full") {
  if (/^(0|off|false|no)$/i.test(String(value))) return "off";
  if (value === "metadata" || value === "full") return value;
  throw new Error("trace mode must be full, metadata or off");
}
export function redact(text) {
  return text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:proj-)?[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16})\b/g, "[REDACTED TOKEN]")
    .replace(/(\bBearer\s+)[^\s"',;]+/gi, "$1[REDACTED]")
    .replace(/(\b(?:[A-Z0-9_]*(?:API_KEY|ACCESS_TOKEN|SECRET_KEY|PASSWORD)|api[-_]?key|password|access[-_]?token)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1[REDACTED]")
    .replace(/(https?:\/\/)[^/\s@]+:[^/\s@]+@/g, "$1[REDACTED]@");
}
export function sanitize(value, seen = new WeakSet()) {
  if (typeof value === "string") return redact(value);
  if (typeof value === "bigint") return String(value);
  if (value == null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value !== "object") return undefined;
  if (seen.has(value)) return "[circular]";
  seen.add(value);
  try {
    if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) {
      const bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      return { omitted_binary: true, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    }
    if (Array.isArray(value)) return value.map(v => sanitize(v, seen));
    const result = Object.create(null);
    for (const [key, item] of Object.entries(value)) {
      if (SECRET_KEY.test(key)) result[key] = "[REDACTED]";
      else if ((key === "data" && /image|audio|file/i.test(String(value.type ?? "")) && typeof item === "string") ||
          (typeof item === "string" && /^data:(?:image|audio|video)\//i.test(item))) {
        result[key] = { omitted_binary: true, encoded_chars: item.length, sha256: createHash("sha256").update(item).digest("hex") };
      } else result[key] = sanitize(item, seen);
    }
    return result;
  } finally { seen.delete(value); }
}

function privateDir(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (process.getuid && stat.uid !== process.getuid()))
    throw new Error("unsafe trace directory: " + path);
  if ((stat.mode & 0o777) !== 0o700) chmodSync(path, 0o700);
  return path;
}
export function traceDirectory(root, runId) {
  if (!ID.test(runId)) throw new Error("invalid trace run id");
  privateDir(root);
  return privateDir(join(root, runId));
}

export function createTrace({ root, runId = randomUUID(), source = "pi", mode = "full", warn = console.error, clock = () => performance.now(), wall = () => new Date() }) {
  const selected = traceMode(mode);
  if (selected === "off") return null;
  if (!/^[a-z][a-z0-9_-]*$/i.test(source)) throw new Error("invalid trace source");
  const dir = traceDirectory(root, runId);
  const path = join(dir, source + "-" + randomUUID() + ".jsonl");
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  let seq = 0, closed = false, failed = false;
  const started = clock();
  let pending = [], pendingBytes = 0, timer;
  const fail = () => {
    if (!failed) { failed = true; warn("agentbox: trace write failed; recording is incomplete (" + path + ")"); }
  };
  const flush = (durable = false) => {
    clearTimeout(timer); timer = undefined;
    if (closed || failed) return;
    try {
      if (pending.length) {
        const bytes = Buffer.from(pending.join(""));
        pending = []; pendingBytes = 0;
        for (let at = 0; at < bytes.length;) {
          const n = writeSync(fd, bytes, at, bytes.length - at);
          if (n <= 0) throw new Error("short trace write");
          at += n;
        }
      }
      if (durable) fsyncSync(fd);
    } catch { fail(); }
  };
  function record(event, metadata = {}, content = undefined, durable = false) {
    if (closed || failed) return;
    try {
      const row = { schema: TRACE_SCHEMA, run_id: runId, source, seq: ++seq,
        timestamp: wall().toISOString(), elapsed_ms: Math.round((clock() - started) * 1000) / 1000,
        event, metadata: sanitize(metadata) };
      if (selected === "full" && content !== undefined) row.content = sanitize(content);
      const line = JSON.stringify(row) + "\n";
      pending.push(line); pendingBytes += Buffer.byteLength(line);
      if (durable || pendingBytes >= 128 * 1024) flush(durable);
      else if (!timer) { timer = setTimeout(flush, 100); timer.unref?.(); }
    } catch { fail(); }
  }
  function close() {
    if (closed) return;
    flush(true); closed = true;
    try { closeSync(fd); } catch { fail(); }
  }
  return { runId, dir, path, mode: selected, record, flush, close, get failed() { return failed; } };
}

// Harness extensions can record decisions without importing Pi or exposing a tool.
export function traceDecision(component, event, data = {}) {
  const counts = Object.fromEntries(Object.entries(data ?? {}).filter(([, value]) => typeof value === "number" || typeof value === "boolean"));
  globalThis[TRACE_KEY]?.record("harness_decision", { component, decision: event, counts }, data, true);
}
