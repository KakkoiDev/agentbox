import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installSmallTools, options } from "./small-tools.mjs";

/** Line-number file tools (the lt CLI) in place of read/edit/write, for small models (LFM). */
export default function (pi: ExtensionAPI) {
  installSmallTools(pi, options());
}
