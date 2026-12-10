/** Entry point of the Mealie plugin's utility process (ADR-012). */
import { runPlugin } from "@skyhold/sdk";
import { createMealiePlugin } from "./plugin";

runPlugin(createMealiePlugin());
