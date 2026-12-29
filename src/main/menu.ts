// The menu of the 夥伴. The tray and the right click on the picture show the same items.
// Plain data, so it can be tested without Electron; main.ts passes it to Menu.buildFromTemplate.

import type { VideoControl } from "../core/buddy-core";
import type { VideoSource } from "../core/ports";
import { TEXT } from "../core/text";

export interface MenuActions {
  /** 「全部停止」. Without it, as in the old version, the menu does not show it. */
  stopAll?(): void;
  openSettings(): void;
  setPrivacyMode(on: boolean): void;
  newConversation(): void;
  quit(): void;
}

/** The subset of Electron's MenuItemConstructorOptions that the menu uses. */
export interface MenuItem {
  label?: string;
  type?: "normal" | "separator" | "checkbox";
  checked?: boolean;
  enabled?: boolean;
  submenu?: MenuItem[];
  click?: (item: { checked: boolean }) => void;
}

/** The 視訊 of the 新版, at the moment when the menu opens. `sources`: the first one is the main screen. */
export interface VideoMenu { sources: VideoSource[]; control: VideoControl }

export function sourceItems(sources: VideoSource[], chosen: string | null, select: (source: VideoSource) => void): MenuItem[] {
  return sources.map((source, i) => ({
    label: i === 0 && !source.id.startsWith("camera:") ? TEXT.menu.mainScreen(source.name) : source.name,
    type: "checkbox",
    checked: source.id === chosen,
    click: () => select(source),
  }));
}

function videoItem({ sources, control }: VideoMenu): MenuItem {
  const label = TEXT.menu.sendVideo;
  if (!control.canSend) return { label, enabled: false };
  const { chosen } = control;
  return {
    label,
    submenu: [
      ...sourceItems(sources, chosen, (source) => control.send(source)),
      { type: "separator" },
      { label: TEXT.menu.stopVideo, enabled: chosen !== null, click: () => control.stop() },
    ],
  };
}

export function buddyMenu(actions: MenuActions, privacyMode: boolean, video?: VideoMenu): MenuItem[] {
  const t = TEXT.menu;
  const { stopAll } = actions;
  return [
    ...(stopAll ? [{ label: t.stopAll, click: () => stopAll() }] : []),
    ...(video ? [videoItem(video)] : []),
    { label: t.settings, click: () => actions.openSettings() },
    { label: t.privacyMode, type: "checkbox", checked: privacyMode, click: (item) => actions.setPrivacyMode(item.checked) },
    { label: t.newConversation, click: () => actions.newConversation() },
    { type: "separator" },
    { label: t.quit, click: () => actions.quit() },
  ];
}
