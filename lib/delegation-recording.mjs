// Host-side mirroring: children can write only their disposable trace directory,
// never the persistent parent trace. Preserve native event timestamps and IDs.
import {lstatSync,readdirSync,openSync,readSync,closeSync,fstatSync,constants} from "node:fs";
import {join} from "node:path";

export function mirrorChildTraces(root,record,{maxBytes=32*1024*1024,intervalMs=250}={}) {
  const files=new Map(),counts={};let visited=0,bytes=0,records=0,malformed=0,errors=0,truncated=false,closed=false;
  const safeRecord=(event,metadata,content)=>{try{record(event,metadata,content);}catch{errors++;}};
  function scan(path,depth=0) {
    if(truncated)return;
    if(depth>3||visited++>=128){truncated=true;return;}
    let entries;
    try{const s=lstatSync(path);if(!s.isDirectory()||s.isSymbolicLink()){errors++;return;}entries=readdirSync(path,{withFileTypes:true});}
    catch(e){if(e.code!=="ENOENT")errors++;return;}
    if(entries.length>128)truncated=true;
    for(const entry of entries.slice(0,128)) {
      if(entry.isDirectory()){scan(join(path,entry.name),depth+1);continue;}
      if(!entry.name.endsWith(".jsonl"))continue;
      if(!entry.isFile()){errors++;continue;}
      read(join(path,entry.name));
    }
  }
  function read(path) {
    let fd;
    try {
      fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      const st=fstatSync(fd);if(!st.isFile()||st.nlink!==1){errors++;return;}
      let file=files.get(path);
      if(!file){if(files.size>=16){truncated=true;return;}file={ino:st.ino,offset:0,pending:Buffer.alloc(0)};files.set(path,file);}
      if(st.ino!==file.ino||st.size<file.offset){errors++;return;}
      while(file.offset<st.size&&!truncated) {
        const size=Math.min(256*1024,st.size-file.offset,maxBytes-bytes);
        if(size<=0){truncated=true;break;}
        const chunk=Buffer.alloc(size),n=readSync(fd,chunk,0,size,file.offset);if(!n)break;
        file.offset+=n;bytes+=n;file.pending=Buffer.concat([file.pending,chunk.subarray(0,n)]);
        let at;
        while((at=file.pending.indexOf(10))>=0) {
          const line=file.pending.subarray(0,at);file.pending=file.pending.subarray(at+1);
          let row;try{row=JSON.parse(line.toString("utf8"));}catch{malformed++;continue;}
          if(!row||typeof row!=="object"||Array.isArray(row)||row.schema!==1||typeof row.event!=="string"){malformed++;continue;}
          records++;counts[row.event]=(counts[row.event]??0)+1;
          safeRecord("child_event",{origin:"untrusted_child_trace",child_run_id:row.run_id,child_source:row.source,child_seq:row.seq,
            child_timestamp:row.timestamp,child_elapsed_ms:row.elapsed_ms,child_event:row.event,child_metadata:row.metadata},row.content);
        }
        if(file.pending.length>2*1024*1024)truncated=true;
      }
    }catch{errors++;}finally{if(fd!==undefined)closeSync(fd);}
  }
  const poll=()=>{visited=0;try{scan(root);}catch{errors++;}};
  const timer=setInterval(poll,intervalMs);timer.unref?.();
  return {poll,close(){
    if(closed)return;closed=true;clearInterval(timer);poll();
    const partialBytes=[...files.values()].reduce((n,f)=>n+f.pending.length,0);
    const summary={bytes,records,files:files.size,malformed,errors,truncated,partialBytes,counts,
      capture:"bounded_polling",possibleCrashTailLoss:true};
    safeRecord("capture_end",summary);return summary;
  }};
}
