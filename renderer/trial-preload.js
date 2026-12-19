// Bridge between renderer/trial.html and the trial process. Plain JavaScript: the window opens before the build.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("trial", {
  onScreen: (fn) => ipcRenderer.on("trial:screen", (_e, screen) => fn(screen)),
  press: (screenId, button) => ipcRenderer.send("trial:press", screenId, button),
});
