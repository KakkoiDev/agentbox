import {createBashTool,createWriteTool} from "@earendil-works/pi-coding-agent";
import {installPlanning} from "./planning.mjs";
export default function(pi:any){installPlanning(pi,{bash:createBashTool(process.cwd()),write:createWriteTool(process.cwd())});}
