// The command line's choices, kept apart from bin/agentbox.mjs so they can be tested: which pi session folder belongs to
// a working folder, what model and thinking level its last session used, and the thinking level a run gets.
import { existsSync, readdirSync, lstatSync, fstatSync, openSync, readSync, closeSync, constants } from "node:fs";
import { join } from "node:path";

/** pi's session folder for a working folder (pi names it after the path: /a/b -> --a-b--). */
export function sessionDir(piHome, cwd) {
  return join(piHome, "sessions", "--" + cwd.replace(/^\//, "").replaceAll("/", "-") + "--");
}

/**
 * The model ("provider/id") and thinking level of the newest session in a folder, or null. 2026-12-04: `agentbox -c`
 * passed pi the default model, so a session begun on another model went on with a model, harness and sandbox port it
 * was not started with; now continuing takes the session's own.
 */
export function lastSession(dir) {
  if (!existsSync(dir) || !lstatSync(dir).isDirectory() || lstatSync(dir).isSymbolicLink()) return null;
  const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"))
    .flatMap(f => { try {const st=lstatSync(join(dir,f));return st.isFile()&&!st.isSymbolicLink()&&st.nlink===1?[{f,t:st.mtimeMs}]:[];}catch{return [];}}).sort((a,b)=>b.t-a.t);
  for (const { f } of files) {
    let model = null, thinking = null;
    let raw,fd;
    try{
      fd=openSync(join(dir,f),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      const st=fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.size>64*1024*1024)continue;
      const buf=Buffer.alloc(st.size+1);let n=0;
      while(n<buf.length){const got=readSync(fd,buf,n,buf.length-n,n);if(!got)break;n+=got;}
      if(n!==st.size)continue;
      raw=buf.subarray(0,n).toString("utf8");
    }catch{continue;}finally{if(fd!==undefined)closeSync(fd);}
    for (const line of raw.split("\n")) {
      if (!line.includes('"model_change"') && !line.includes('"thinking_level_change"')) continue;
      try {
        const e = JSON.parse(line);
        if (e.type === "model_change" && e.provider && e.modelId) model = `${e.provider}/${e.modelId}`;
        if (e.type === "thinking_level_change" && e.thinkingLevel) thinking = e.thinkingLevel;
      } catch {}
    }
    if (model) return { model, thinking, file: join(dir, f) };
  }
  return null;
}

/** Whether a pi config says this model can think. */
export function thinks(providers, model) {
  const i = model.indexOf("/");
  return !!providers?.[model.slice(0, i)]?.models?.find((m) => m.id === model.slice(i + 1))?.reasoning;
}

/**
 * The thinking level a run gets, and where it comes from: --thinking, the continued session's, the config's, else
 * "high" for a model that thinks (the level the benches measured agentbox's models at), else pi's own default.
 */
export function chooseThinking({ asked, session, configured, reasoning }) {
  if (asked) return { level: asked, why: "--thinking" };
  if (session) return { level: session, why: "the session's" };
  if (configured) return { level: configured, why: "your default" };
  if (reasoning) return { level: "high", why: "the benches' level" };
  return { level: null, why: "" };
}

/** A short description of a model for lists and the picker: window, thinking, pictures. */
export function describe(m) {
  const k = m.contextWindow ? `${Math.round(m.contextWindow / 1024)}k` : "";
  return [k, m.reasoning ? "thinks" : "", (m.input ?? []).includes("image") ? "reads images" : ""].filter(Boolean).join(", ");
}

/** The models to list: config "hide" holds parts of names (bench variants, duplicate pulls) that `agentbox models` and
 * the picker leave out; they still run with -m. `all` lists every one; `keep` (your default model) always shows. */
export function shown(list, { hide = [], all = false, keep = null } = {}) {
  if (all || !hide.length) return list;
  return list.filter((x) => x.name === keep || !hide.some((h) => x.name.includes(h)));
}
