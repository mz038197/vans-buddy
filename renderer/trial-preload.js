// Bridge between renderer/trial.html and the trial process. Plain JavaScript: the window opens before the build.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("trial", {
  onScreen: (fn) => ipcRenderer.on("trial:screen", (_e, screen) => fn(screen)),
  // `text`: only the key that Vans pastes. It stays in memory.
  press: (screenId, button, text) => ipcRenderer.send("trial:press", screenId, button, text),
});
