import {openSync,readSync,closeSync} from "node:fs";
import {StringDecoder} from "node:string_decoder";
const [path,ownerText,deadlineText]=process.argv.slice(2),owner=Number(ownerText),deadline=Number(deadlineText);
if(!path||!Number.isInteger(owner)||owner<1||!Number.isFinite(deadline))process.exit(2);
const decoder=new StringDecoder("utf8"),buffer=Buffer.alloc(65536);let offset=0;
// Child text is untrusted. Strip terminal controls, including ESC/OSC, instead
// of letting a model manipulate the terminal or clipboard through its output.
const plain=text=>text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g,"");
function tick(){
  if(Date.now()>deadline)process.exit(0);
  let fd;
  try {
    process.kill(owner,0);fd=openSync(path,"r");
    let n;while((n=readSync(fd,buffer,0,buffer.length,offset))>0){offset+=n;process.stdout.write(plain(decoder.write(buffer.subarray(0,n))));}
  }catch{process.exit(0);}finally{if(fd!==undefined)closeSync(fd);}
}
tick();setInterval(tick,200);
