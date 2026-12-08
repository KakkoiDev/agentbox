// The guest's side of the file relay: stream one response file to the HTTP client as the host writes it.
// 2026-12-09, measured in an Apple Container VM: the host's ".end" marker becomes visible in the guest before the last
// bytes of ".body" do (160-370 ms later, 5 of 5 responses). Ending at the marker cut every response short, so pi saw
// "terminated" and no tool call ever ran. After the marker, keep reading until its byte count arrives (bounded).
import { openSync, readSync, existsSync, readFileSync, closeSync } from "node:fs";

const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));

export async function streamResponse({ stem, write, closed = () => false, deadline, lateMs = 5000,
  fs = { openSync, readSync, existsSync, readFileSync, closeSync }, wait = pause }) {
  const fd = fs.openSync(stem + ".body", "r");
  try {
    let pos = 0, end = null, lateUntil = 0;
    const buf = Buffer.alloc(65536);
    while (!closed() && Date.now() < deadline) {
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (n) {
        pos += n;
        if (end && pos > end.bytes) throw Error("more bytes than the relay sent");
        await write(Buffer.from(buf.subarray(0, n)));
        continue;
      }
      if (!end && fs.existsSync(stem + ".end")) {
        end = JSON.parse(fs.readFileSync(stem + ".end", "utf8"));
        lateUntil = Date.now() + lateMs;
      }
      if (end) {
        if (!end.ok) throw Error("incomplete inference");
        if (pos === end.bytes) return pos;
        if (pos > end.bytes) throw Error("more bytes than the relay sent");
        if (Date.now() >= lateUntil) throw Error("relay bytes never arrived: " + pos + " of " + end.bytes);
      }
      await wait(20);
    }
    throw Error("relay timeout");
  } finally {
    fs.closeSync(fd);
  }
}
