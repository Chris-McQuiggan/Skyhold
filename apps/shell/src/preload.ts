/**
 * Preload for the UI view (sandboxed, context-isolated). It exposes nothing but a marker, and
 * hands the page a MessagePort for the core bridge (design 3.3) when the page asks for one.
 * All communication then goes through that port using the bridge protocol; there is no other
 * IPC surface.
 */
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("skyhold", {
	platform: process.platform,
	shell: true,
});

window.addEventListener("message", (event) => {
	if (event.source === window && event.data === "skyhold:connect")
		ipcRenderer.send("skyhold:connect");
});
ipcRenderer.on("skyhold:port", (event) => {
	window.postMessage("skyhold:port", "*", event.ports);
});
