/**
 * The video resolution cap for T3 web views (ADR-010, YouTube plugin D8). Loaded only
 * into views whose declaration sets `maxVideoHeight`, sandboxed and with context isolation. It
 * exposes nothing to the page and reads nothing from it: it only makes the page's own questions
 * about what it can decode answer "no" for formats larger than the cap, so an adaptive player
 * picks a format within it. The cap arrives as `--sky-max-video-height=<px>`.
 */
import { contextBridge } from "electron";
import { capVideoFormats } from "./web-cap";

const arg = process.argv.find((a) => a.startsWith("--sky-max-video-height="));
const max = Number(arg?.split("=")[1]);
if (Number.isFinite(max) && max > 0)
	contextBridge.executeInMainWorld({ func: capVideoFormats, args: [max] });
