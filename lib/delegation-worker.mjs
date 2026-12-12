// A separate watchdog keeps a delegated task bounded if its host broker crashes.
import {spawn} from "node:child_process";

const deadline=Number(process.env.AGENTBOX_DELEGATE_DEADLINE_MS);
const owner=Number(process.env.AGENTBOX_DELEGATE_OWNER_PID);
if(!Number.isSafeInteger(deadline)||deadline<=Date.now()||deadline>Date.now()+901000||!Number.isSafeInteger(owner)||owner<=1)
  throw new Error("invalid delegated worker deadline or owner");
let stopping=false;
function stop() {
  if(stopping)return;stopping=true;
  setTimeout(()=>{try{process.kill(-process.pid,"SIGKILL");}catch{process.exit(1);}},250);
  try{process.kill(-process.pid,"SIGTERM");}catch{process.exit(1);}
}
process.on("SIGTERM",stop);process.on("SIGINT",stop);process.on("SIGHUP",stop);
const timer=setTimeout(stop,deadline-Date.now());
const check=setInterval(()=>{if(process.ppid!==owner)stop();},500);
if(process.ppid!==owner)stop();
else {
  const child=spawn(process.execPath,process.argv.slice(2),{stdio:"inherit",env:process.env});
  child.once("error",error=>{console.error(error.message);stop();});
  child.once("exit",(code,signal)=>{
    if(stopping)return;
    clearTimeout(timer);clearInterval(check);process.exit(code??(signal?1:0));
  });
}
