import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installStayInside, options } from "./stay-inside.mjs";

/** Searches (find /, grep -r ~, mdfind...) outside the folder pi works in are refused, with a note to answer now. */
export default function (pi: ExtensionAPI) {
  installStayInside(pi, options());
}
