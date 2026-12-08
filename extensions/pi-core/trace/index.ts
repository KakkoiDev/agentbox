import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installTrace } from "./trace.mjs";

export default function (pi: ExtensionAPI) {
  installTrace(pi);
}
