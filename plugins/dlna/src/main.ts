/** Entry point of the DLNA plugin's utility process (ADR-012). */
import { runPlugin } from "@skyhold/sdk";
import { createDlnaPlugin } from "./plugin";

runPlugin(createDlnaPlugin());
