// Bridge between the hidden pages of a 通話 and the trial process (src/trial/live/page.ts). THROWAWAY code for VC-329.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("live", {
  /** `commands`: what the trial process may ask this page to do. Each one can be async. */
  serve: (commands) =>
    ipcRenderer.on("live:do", async (_e, n, name, arg) => {
      try {
        ipcRenderer.send("live:done", n, null, await commands[name](arg));
      } catch (err) {
        ipcRenderer.send("live:done", n, `${err.name}: ${err.message}`);
      }
    }),
  emit: (event) => ipcRenderer.send("live:event", event),
});
