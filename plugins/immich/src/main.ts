/** Entry point of the Immich plugin's utility process (ADR-012). */
import { runPlugin } from "@skyhold/sdk";
import { createImmichPlugin } from "./plugin";

runPlugin(createImmichPlugin());
