// Bridge between the pages (renderer/) and the main process. The pages have no Node access.
import { contextBridge, ipcRenderer } from "electron";
import type { HeardWords } from "../core/heard";
import type { SettingsText } from "../core/text";
import type { CallVoice } from "../core/call-voice";
import type { BuddyLanguage } from "../core/language";
import type { HeardWordsFields, HeardWordsResult } from "./settings";

type Listener<T> = (value: T) => void;
const on = <T>(channel: string, fn: Listener<T>) => ipcRenderer.on(channel, (_e, value: T) => fn(value));

contextBridge.exposeInMainWorld("buddy", {
  // main -> 夥伴 page
  onState: (fn: Listener<string>) => on("buddy:state", fn),
  onBubble: (fn: Listener<string | null>) => on("buddy:bubble", fn),
  onVideo: (fn: Listener<{ text: string; camera: boolean } | null>) => on("buddy:video", fn),
  onPreview: (fn: Listener<string>) => on("buddy:preview", fn),
  onCue: (fn: Listener<string>) => on("buddy:cue", fn),
  onRecord: (fn: Listener<boolean>) => on("buddy:record", fn),
  onSpeak: (fn: Listener<{ id: number; text: string; lang: string; voices: string[] }>) => on("buddy:speak", fn),
  onSpeechStop: (fn: Listener<void>) => on("buddy:speech-stop", fn),
  onLook: (fn: Listener<unknown>) => on("buddy:look", fn),
  // 夥伴 page -> main
  click: () => ipcRenderer.send("buddy:click"),
  recorded: (data: ArrayBuffer, mime: string) => ipcRenderer.send("buddy:recorded", data, mime),
  speechEnded: () => ipcRenderer.send("buddy:speech-ended"),
  microphoneReady: () => ipcRenderer.send("buddy:mic-ready"),
  microphoneFailed: () => ipcRenderer.send("buddy:mic-failed"),
  hover: (over: boolean) => ipcRenderer.send("buddy:hover", over),
  dragStart: (x: number, y: number) => ipcRenderer.send("buddy:drag-start", x, y),
  dragMove: (x: number, y: number) => ipcRenderer.send("buddy:drag-move", x, y),
  dragEnd: () => ipcRenderer.send("buddy:drag-end"),
  menu: () => ipcRenderer.send("buddy:menu"),
  spoken: (id: number) => ipcRenderer.send("buddy:spoken", id),
  // settings page
  getSettingsText: (): Promise<SettingsText> => ipcRenderer.invoke("text:settings"),
  getKeySource: (): Promise<string> => ipcRenderer.invoke("settings:key-source"),
  getHistory: (): Promise<unknown[]> => ipcRenderer.invoke("settings:history"),
  saveKey: (key: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke("settings:save-key", key),
  getWakeKey: (): Promise<number | null> => ipcRenderer.invoke("settings:wake-key"),
  detectKey: (on: boolean) => ipcRenderer.send("settings:detect", on),
  onKeySeen: (fn: Listener<number>) => on("settings:key-seen", fn),
  setWakeKey: (vk: number | null): Promise<number | null> => ipcRenderer.invoke("settings:set-wake-key", vk),
  getEarphoneKey: (): Promise<boolean> => ipcRenderer.invoke("settings:earphone-key"),
  setEarphoneKey: (on: boolean): Promise<boolean> => ipcRenderer.invoke("settings:set-earphone-key", on),
  getNewVersion: (): Promise<boolean> => ipcRenderer.invoke("settings:new-version"),
  setNewVersion: (on: boolean): Promise<boolean> => ipcRenderer.invoke("settings:set-new-version", on),
  getCallVoice: (): Promise<CallVoice> => ipcRenderer.invoke("settings:call-voice"),
  setCallVoice: (voice: CallVoice): Promise<CallVoice> => ipcRenderer.invoke("settings:set-call-voice", voice),
  /** The line about the 通話 of this month, or "" when the 新版 is off. */
  getLiveUsage: (): Promise<string> => ipcRenderer.invoke("settings:live-usage"),
  getCursorOverlay: (): Promise<boolean> => ipcRenderer.invoke("settings:cursor-overlay"),
  setCursorOverlay: (on: boolean): Promise<boolean> => ipcRenderer.invoke("settings:set-cursor-overlay", on),
  getShortcuts: (): Promise<{ name: string; target: string }[]> => ipcRenderer.invoke("settings:shortcuts"),
  setShortcuts: (list: { name: string; target: string }[]): Promise<{ name: string; target: string }[]> =>
    ipcRenderer.invoke("settings:set-shortcuts", list),
  getLook: (): Promise<unknown> => ipcRenderer.invoke("settings:look"),
  pickPicture: (slot: string): Promise<unknown> => ipcRenderer.invoke("settings:pick-picture", slot),
  clearPicture: (slot: string): Promise<unknown> => ipcRenderer.invoke("settings:clear-picture", slot),
  setOutput: (patch: { privacyMode?: boolean; voiceReplies?: boolean }): Promise<unknown> => ipcRenderer.invoke("settings:set-output", patch),
  getPermissions: (): Promise<{ name: string; label: string; on: boolean }[]> => ipcRenderer.invoke("settings:permissions"),
  setPermission: (name: string, on: boolean): Promise<{ name: string; label: string; on: boolean }[]> =>
    ipcRenderer.invoke("settings:set-permission", name, on),
  getHeardWords: (): Promise<HeardWords> => ipcRenderer.invoke("settings:heard-words"),
  setHeardWords: (fields: HeardWordsFields): Promise<HeardWordsResult> =>
    ipcRenderer.invoke("settings:set-heard-words", fields),
  getLanguage: (): Promise<BuddyLanguage> => ipcRenderer.invoke("settings:language"),
  setLanguage: (language: BuddyLanguage): Promise<BuddyLanguage> => ipcRenderer.invoke("settings:set-language", language),
  onSettingsChanged: (fn: Listener<unknown>) => on("settings:changed", fn),
});
