/** Entry point of the UK Transit plugin's utility process (ADR-012). */
import { runPlugin } from "@skyhold/sdk";
import { createUkTransitPlugin } from "./plugin";

runPlugin(createUkTransitPlugin());
