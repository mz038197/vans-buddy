// Bridge from the 通話頁 (renderer/call.js) to the main process (call-page.ts). The other way is executeJavaScript.
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("callHost", {
  emit: (event: unknown) => ipcRenderer.send("call:event", event),
  videoEnded: (request: number) => ipcRenderer.send("call:video-ended", request),
  preview: (request: number, frame: string) => ipcRenderer.send("call:preview", request, frame),
});
