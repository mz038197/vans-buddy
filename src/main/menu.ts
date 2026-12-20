// The menu of the 夥伴. The tray and the right click on the picture show the same items.
// Plain data, so it can be tested without Electron; main.ts passes it to Menu.buildFromTemplate.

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
  click?: (item: { checked: boolean }) => void;
}

export function buddyMenu(actions: MenuActions, privacyMode: boolean): MenuItem[] {
  const t = TEXT.menu;
  const { stopAll } = actions;
  return [
    ...(stopAll ? [{ label: t.stopAll, click: () => stopAll() }] : []),
    { label: t.settings, click: () => actions.openSettings() },
    { label: t.privacyMode, type: "checkbox", checked: privacyMode, click: (item) => actions.setPrivacyMode(item.checked) },
    { label: t.newConversation, click: () => actions.newConversation() },
    { type: "separator" },
    { label: t.quit, click: () => actions.quit() },
  ];
}
