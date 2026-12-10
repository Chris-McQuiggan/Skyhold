/** Entry point of the Music Assistant plugin's utility process (ADR-012). */
import { runPlugin } from "@skyhold/sdk";
import { createMusicAssistantPlugin } from "./plugin";

runPlugin(createMusicAssistantPlugin());
