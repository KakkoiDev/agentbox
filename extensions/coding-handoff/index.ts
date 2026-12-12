import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installCodingHandoff } from "./handoff.mjs";

export default function (pi: ExtensionAPI) {
  installCodingHandoff(pi);
}
