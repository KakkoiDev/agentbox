import {sessionProfile} from './sandbox.mjs';
import {realpathSync} from 'node:fs';
/** Shell inspection uses a peer sandbox, not nested sandboxing or a shell allowlist. */
export function inspectionProfile(options) {
 const paths=(options.paths??[]).map(p=>({...p,access:'ro'}));
 let profile=sessionProfile({...options,state:options.tmp,cache:options.tmp,paths});
 // Last rule wins: project and explicitly granted folders are read-only here.
 for(const path of [options.work,...paths.map(p=>p.path)]) {
  let canonical;try{canonical=realpathSync(path);}catch{canonical=path;}
  profile+=`(deny file-write* (subpath ${JSON.stringify(canonical)}))\n`;
 }
 return profile;
}
