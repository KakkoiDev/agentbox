import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installKeepGoing, options } from "./keep-going.mjs";

/** A turn cut by the output limit is followed by "act now", and models that overthink get the rules that stopped it. */
export default function (pi: ExtensionAPI) {
  installKeepGoing(pi, options());
}
