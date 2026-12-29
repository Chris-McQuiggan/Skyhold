/** Entry point of the Seneschal plugin's utility process (ADR-012). */
import { runPlugin } from "@skyhold/sdk";
import { createSeneschalPlugin } from "./plugin";

runPlugin(createSeneschalPlugin());
