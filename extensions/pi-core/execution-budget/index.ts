import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installExecutionBudget } from "./budget.mjs";

export default function (pi: ExtensionAPI) {
  installExecutionBudget(pi);
}
