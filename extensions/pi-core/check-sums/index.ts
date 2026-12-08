import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installCheckSums } from "./check-sums.mjs";

/** A written-out sum in the final answer that does not add up sends the task back once with the right result. */
export default function (pi: ExtensionAPI) {
  installCheckSums(pi);
}
