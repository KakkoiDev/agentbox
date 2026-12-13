// Recognize a small read-only discovery grammar; never evaluate shell substitutions.
// This is a workflow convenience, not a replacement for the OS sandbox.
export function discoveryCommand(command) {
 if(typeof command!=="string"||!command.trim()||/[`$\n\r(){}]/.test(command))return false;
 const tokens=command.match(/"[^"\n]*"|'[^'\n]*'|&&|\|\||[;|&<>]|[^\s;&|<>]+/g)??[];
 const commands=[[]];
 for(let i=0;i<tokens.length;i++) {
  let t=tokens[i];
  // Only discard stderr or merge it into stdout. No filesystem redirection.
  if(t==='2'&&tokens[i+1]==='>'&&tokens[i+2]==='/dev/null'){i+=2;continue;}
  if(t==='2'&&tokens[i+1]==='>'&&tokens[i+2]==='&'&&tokens[i+3]==='1'){i+=3;continue;}
  if([';','&&','||','|'].includes(t)){if(!commands.at(-1).length)return false;commands.push([]);continue;}
  if(['&','<','>'].includes(t))return false;
  if(t[0]==='"'||t[0]==="'")t=t.slice(1,-1);
  commands.at(-1).push(t);
 }
 return commands.every(([exe,...args])=>['pwd','ls','cat','head','tail','rg','echo','printf','wc'].includes(exe)&&
  !args.some(a=>/[<>]/.test(a))&&!(exe==='rg'&&args.some(a=>/^--pre(?:=|$)/.test(a)))&&
  !(exe==='printf'&&args.some(a=>a==='-v')));
}
