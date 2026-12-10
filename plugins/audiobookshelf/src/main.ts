/** Entry point of the Audiobookshelf plugin's utility process (ADR-012). */
import { runPlugin } from "@skyhold/sdk";
import { createAudiobookshelfPlugin } from "./plugin";

runPlugin(createAudiobookshelfPlugin());
