import {spawnSync} from "node:child_process";
import {appendFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";

export function openTmuxTaskView({folder,id,model,seconds,pkg,session,run=spawnSync}) {
  const call=args=>{
    const r=run("tmux",args,{encoding:"utf8",timeout:3000});
    if(r.error||r.status!==0)throw new Error("tmux task window unavailable: "+(r.error?.message||r.stderr||"command failed").trim());
    return r.stdout.trim();
  };
  // Resolve a stable session ID. Never interpolate model/task text into shell code.
  const target=call(["display-message","-p",...(session?["-t",session]:process.env.TMUX_PANE?["-t",process.env.TMUX_PANE]:[]),"#{session_id}"]);
  if(!/^\$\d+$/.test(target))throw new Error("invalid tmux session ID");
  const log=join(folder,"live.log");
  writeFileSync(log,`Agentbox child ${id}\nModel: ${model}\nLive output; the parent verifies returned files.\n\n`,{mode:0o600});
  const label="ab-"+model.split("/").pop().replace(/[^a-zA-Z0-9_-]/g,"-").slice(0,24)+"-"+id.slice(0,6);
  const window=call(["new-window","-d","-P","-F","#{window_id}","-t",target+":","-n",label,
    process.execPath,join(pkg,"lib/delegation-tmux-monitor.mjs"),log,String(process.pid),String(Date.now()+(seconds+30)*1000)]);
  if(!/^@\d+$/.test(window))throw new Error("invalid tmux task window ID");
  try{call(["set-option","-w","-t",window,"remain-on-exit","off"]);}catch(e){try{call(["kill-window","-t",window]);}catch{}throw e;}
  return {
    write(chunk){try{appendFileSync(log,chunk);}catch{}},
    close(){try{call(["kill-window","-t",window]);}catch{}},
  };
}
