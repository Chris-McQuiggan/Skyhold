/** Entry point of the Home Assistant plugin's utility process (ADR-012). */
import { runPlugin } from "@skyhold/sdk";
import { createHomeAssistantPlugin } from "./plugin";

runPlugin(createHomeAssistantPlugin());
