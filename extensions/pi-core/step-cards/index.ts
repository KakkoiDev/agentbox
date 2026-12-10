import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installStepCards, options } from "./step-cards.mjs";

/** The card is the thinking: a hypothesis and an expectation before each call; the harness keeps the notebook. */
export default function (pi: ExtensionAPI) {
  installStepCards(pi, options());
}
