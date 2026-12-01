// Bridge between the pages (renderer/) and the main process. The pages have no Node access.
import { contextBridge, ipcRenderer } from "electron";

type Listener<T> = (value: T) => void;
const on = <T>(channel: string, fn: Listener<T>) => ipcRenderer.on(channel, (_e, value: T) => fn(value));

contextBridge.exposeInMainWorld("buddy", {
  // main -> 夥伴 page
  onState: (fn: Listener<string>) => on("buddy:state", fn),
  onBubble: (fn: Listener<string | null>) => on("buddy:bubble", fn),
  onCue: (fn: Listener<string>) => on("buddy:cue", fn),
  onRecord: (fn: Listener<boolean>) => on("buddy:record", fn),
  onSpeak: (fn: Listener<string>) => on("buddy:speak", fn),
  // 夥伴 page -> main
  click: () => ipcRenderer.send("buddy:click"),
  recorded: (data: ArrayBuffer, mime: string) => ipcRenderer.send("buddy:recorded", data, mime),
  hover: (over: boolean) => ipcRenderer.send("buddy:hover", over),
  dragStart: (x: number, y: number) => ipcRenderer.send("buddy:drag-start", x, y),
  dragMove: (x: number, y: number) => ipcRenderer.send("buddy:drag-move", x, y),
  dragEnd: () => ipcRenderer.send("buddy:drag-end"),
  // settings page
  getKeySource: (): Promise<string> => ipcRenderer.invoke("settings:key-source"),
  getHistory: (): Promise<unknown[]> => ipcRenderer.invoke("settings:history"),
  saveKey: (key: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke("settings:save-key", key),
  getWakeKey: (): Promise<number | null> => ipcRenderer.invoke("settings:wake-key"),
  detectKey: (on: boolean) => ipcRenderer.send("settings:detect", on),
  onKeySeen: (fn: Listener<number>) => on("settings:key-seen", fn),
  setWakeKey: (vk: number | null): Promise<number | null> => ipcRenderer.invoke("settings:set-wake-key", vk),
  getShortcuts: (): Promise<{ name: string; target: string }[]> => ipcRenderer.invoke("settings:shortcuts"),
  setShortcuts: (list: { name: string; target: string }[]): Promise<{ name: string; target: string }[]> =>
    ipcRenderer.invoke("settings:set-shortcuts", list),
});
