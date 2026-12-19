// Bridge between renderer/trial.html and the trial process.
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("trial", {
  onScreen: (fn: (screen: unknown) => void) => ipcRenderer.on("trial:screen", (_e, screen) => fn(screen)),
  press: (screenId: string, button: string) => ipcRenderer.send("trial:press", screenId, button),
});
