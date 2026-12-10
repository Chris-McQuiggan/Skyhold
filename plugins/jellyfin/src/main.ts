/** Entry point of the Jellyfin plugin's utility process (ADR-012). */
import { runPlugin } from "@skyhold/sdk";
import { createJellyfinPlugin } from "./plugin";

runPlugin(createJellyfinPlugin());
