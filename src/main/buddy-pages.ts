// The pages of the 夥伴 in its 專用 Chrome (ADR 0013): open one, show one, list them.
// It finds a tab by its fixed number, never by its title, because a title changes after a redirect.
// Tests give a fake Agent Browser and a fake desktop.
import { statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import type { BrowserCommand, ChromeFacts } from "./agent-browser";
import { defineTool, type BuddyTool } from "./buddy-mcp";
import { untilStopped, type DesktopCommand, type WindowInfo } from "./desktop-types";
import { CHROME_TEXT } from "./buddy-tab";

export const PAGE_REASON = {
  noChrome: (reason: string) => `專用 Chrome 打不開：${reason}不要用別的方法開網頁，停下來告訴組長。`,
  noWindow: "找不到專用 Chrome 的視窗。",
  notInFront: (reason: string) => `網頁開著，但沒辦法拉到最前面：${reason}再用 show_page 試一次；還是不行時，告訴組長。`,
  notLoaded: (url: string) => `網頁打不開：${url}。網址可能不對，或網路不通。`,
  noPages: "專用 Chrome 沒有開著的網頁。",
  noTab: (tab: string, pages: string) => `沒有分頁 ${tab}。現在開著：\n${pages}`,
  openedBefore: (page: string) =>
    `這個網址以前開過，那個分頁後來換了網址：\n${page}\n老師要的就是它時，用 show_page 切過去。真的要再開一份時，用 open_page 加 again: true。`,
  teacherPage: (title: string) =>
    `目前網頁是老師自己開的分頁「${title}」，用 Claude in Chrome 操作它。老師要的是夥伴分頁時，用 list_pages 找編號，再用 show_page 加 tab。`,
  notWeb: (url: string) => `這不是 http 或 https 網址：${url}`,
} as const;

interface Tab {
  tabId: string;
  /** The number that Chrome gives the tab. It stays the same when the background program of Agent Browser starts again; `tabId` starts again at t1. */
  targetId: string;
  url: string;
  title: string;
  active: boolean;
}

/** The window can come a moment after Chrome starts. */
const WINDOW_TRIES = 15;
const WINDOW_WAIT_MS = 100;

/** They show nothing that anybody needs. */
const EMPTY = /^(?:about:blank$|chrome-error:)/;

/** Two addresses of the same page: http or https, with or without www. and the last slash. */
function samePage(url: string): string {
  try {
    const { host, pathname, search, hash } = new URL(url);
    return host.replace(/^www\./, "") + pathname.replace(/\/+$/, "") + search + hash;
  } catch {
    return url;
  }
}

const line = ({ tabId, title, url }: Tab) => `${tabId}「${title}」${url}`;
const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

export class BuddyPages {
  /** The title of the 目前網頁 when it is a tab of the teacher. Else the 目前網頁 is the active tab of Agent Browser. */
  private teacherTab: string | null = null;
  /** By targetId: the addresses that the 夥伴 opened there, and where the tab was after that. */
  private readonly opened = new Map<string, { asked: Set<string>; landed: string }>();
  /** By the address of a file on this computer: when it was changed last, as the 夥伴 showed it. */
  private readonly files = new Map<string, number>();
  /** The numbers that Claude Code knows, with their targetId. */
  private readonly told = new Map<string, string>();

  constructor(private readonly browser: BrowserCommand, private readonly facts: () => Promise<ChromeFacts>, private readonly desktop: DesktopCommand) {}

  /** 開新對話. The pages stay open. */
  newConversation(): void {
    this.teacherTab = null;
    this.told.clear();
  }

  /** The teacher said 「用我開的這個分頁」, and the 夥伴 works in it now. */
  usesTeacherTab(title: string): void {
    this.teacherTab = title;
  }

  /** The process of the 專用 Chrome, or null when it is not open. */
  async chromePid(): Promise<number | null> {
    return (await this.running()) ? (await this.facts()).pid : null;
  }

  /** Open a page in front, or show it when it is open already. `again`: open it one more time. */
  async open(url: string, again = false, stopped?: AbortSignal): Promise<string> {
    // This also starts Chrome.
    const tabs = await this.tabs().catch((err) => {
      throw new Error(PAGE_REASON.noChrome(reasonOf(err)));
    });
    if (!again) {
      const wanted = samePage(url);
      const before = tabs.filter((tab) => this.opened.get(tab.targetId)?.asked.has(wanted));
      const same = tabs.find((tab) => samePage(tab.url) === wanted) ?? before.find((tab) => this.opened.get(tab.targetId)!.landed === samePage(tab.url));
      if (same) return `這個網頁已經開著，沒有再開一份。${await this.bringUp(same, stopped)}`;
      if (before.length) throw new Error(PAGE_REASON.openedBefore((await this.named(before)).map(line).join("\n")));
    }
    stopped?.throwIfAborted();
    const { tabId, targetId } = (await this.browser(["tab", "new", url])) as Tab;
    this.told.set(tabId, targetId);
    // Before the next steps: they can fail, and the page is open then too.
    this.opened.set(targetId, { asked: new Set([samePage(url)]), landed: "" });
    this.teacherTab = null;
    // Chrome starts with an empty tab.
    for (const tab of tabs) if (EMPTY.test(tab.url)) await this.browser(["tab", "close", tab.tabId]).catch(() => {});
    await this.toFront(stopped);
    // It is in front already, so a page that loads slowly is no failure.
    await this.browser(["wait", "--load", "domcontentloaded"]).catch(() => {});
    const { url: landed } = (await this.browser(["get", "url"])) as { url: string };
    if (landed.startsWith("chrome-error:")) {
      this.opened.delete(targetId);
      throw new Error(PAGE_REASON.notLoaded(url));
    }
    this.opened.set(targetId, { asked: new Set([samePage(url)]), landed: samePage(landed) });
    const { title } = (await this.browser(["get", "title"])) as { title: string };
    return `已打開並顯示 ${line({ tabId, targetId, title, url: landed, active: true })}`;
  }

  /** Open an HTML file of this computer in front. One that is open already loads again only when the file is not the same any more. */
  async openFile(file: string, stopped?: AbortSignal): Promise<string> {
    const url = pathToFileURL(file).href;
    const changed = statSync(file).mtimeMs;
    const before = this.files.get(url);
    const shown = await this.open(url, false, stopped);
    if (before !== undefined && before !== changed) await this.browser(["reload"]);
    this.files.set(url, changed);
    return shown;
  }

  /** Show a page of the 夥伴. Without `tab`: the 目前網頁. */
  async show(tab?: string, stopped?: AbortSignal): Promise<string> {
    if (!tab && this.teacherTab !== null) throw new Error(PAGE_REASON.teacherPage(this.teacherTab));
    const tabs = (await this.running()) ? await this.tabs() : [];
    if (!tabs.length) throw new Error(PAGE_REASON.noPages);
    const known = tab && this.told.get(tab);
    const page = tabs.find((one) => (known ? one.targetId === known : tab ? one.tabId === tab : one.active));
    if (!page) throw new Error(PAGE_REASON.noTab(tab ?? "", (await this.named(tabs)).map(line).join("\n")));
    return this.bringUp(page, stopped);
  }

  async list(): Promise<string> {
    const teacher = this.teacherTab === null ? "" : `\n目前網頁是老師自己開的分頁「${this.teacherTab}」。`;
    const tabs = (await this.running()) ? await this.named(await this.tabs()) : [];
    if (!tabs.length) return PAGE_REASON.noPages + teacher;
    return tabs.map((tab) => line(tab) + (tab.active && this.teacherTab === null ? "（目前網頁）" : "")).join("\n") + teacher;
  }

  /** Asks without a start of Chrome. */
  private async running(): Promise<boolean> {
    const { runtime } = (await this.browser(["session", "info"])) as { runtime?: { browserLaunched?: boolean } | null };
    return runtime?.browserLaunched === true;
  }

  private async tabs(): Promise<Tab[]> {
    const { tabs } = (await this.browser(["tab", "list"])) as { tabs: Tab[] };
    return tabs;
  }

  /** For Claude Code: with the titles of now. */
  private async named(tabs: Tab[]): Promise<Tab[]> {
    const { titles } = await this.facts();
    for (const { tabId, targetId } of tabs) this.told.set(tabId, targetId);
    return tabs.map((tab) => ({ ...tab, title: titles.get(tab.targetId) ?? tab.title }));
  }

  private async bringUp(tab: Tab, stopped?: AbortSignal): Promise<string> {
    stopped?.throwIfAborted();
    // While a page asks something in a dialog, Agent Browser cannot switch to it: that waits 30 s and fails.
    const asks = tab.active && ((await this.browser(["dialog", "status"])) as { hasDialog?: boolean }).hasDialog === true;
    const page = asks ? (await this.named([tab]))[0]! : ((await this.browser(["tab", tab.targetId])) as Tab);
    this.told.set(page.tabId, tab.targetId);
    this.teacherTab = null;
    await this.toFront(stopped);
    return `已顯示 ${line(page)}`;
  }

  /** The window of the 專用 Chrome goes in front of all others. */
  private async toFront(stopped?: AbortSignal): Promise<void> {
    const desktop = untilStopped(this.desktop, stopped);
    try {
      const { pid } = await this.facts();
      let windows: WindowInfo[] = [];
      for (let i = 0; i < WINDOW_TRIES && !windows.length; i++) {
        if (i) await new Promise((resolve) => setTimeout(resolve, WINDOW_WAIT_MS));
        windows = (((await desktop(["list-windows", "--app", CHROME_TEXT.app])) ?? []) as WindowInfo[]).filter((win) => win.pid === pid);
      }
      // list-windows gives the top window first.
      const win = windows.find((one) => one.is_focused) ?? windows.find((one) => !one.minimized) ?? windows[0];
      if (!win) throw new Error(PAGE_REASON.noWindow);
      if (win.minimized) await desktop(["restore", "--window-id", win.id, "--headed"]);
      if (!win.is_focused) await desktop(["focus-window", "--window-id", win.id, "--headed"]);
    } catch (err) {
      stopped?.throwIfAborted();
      throw new Error(PAGE_REASON.notInFront(reasonOf(err)));
    }
  }
}

export function buddyPageTools(pages: BuddyPages): BuddyTool[] {
  return [
    defineTool({
      name: "open_page",
      description: "Open a web page in the 專用 Chrome of the 夥伴 and bring it to the front. A page that is open already is shown, not opened again. Returns its tab number, for example t2.",
      inputSchema: {
        url: z.string().describe("The full URL, with http:// or https://"),
        again: z.boolean().optional().describe("Open it one more time. Only when the teacher wants a second copy."),
      },
      annotations: { openWorldHint: true },
      run: ({ url, again }, { stopped }) => {
        if (!/^https?:\/\//i.test(url)) throw new Error(PAGE_REASON.notWeb(url));
        return pages.open(url, again, stopped);
      },
    }),
    defineTool({
      name: "show_page",
      description: "Bring a page of the 夥伴 to the front. Without tab: the 目前網頁. Call it once before you work in a page with the agent-browser tools.",
      inputSchema: { tab: z.string().regex(/^t\d+$/).optional().describe("The tab number from open_page or list_pages, for example t2") },
      run: ({ tab }, { stopped }) => pages.show(tab, stopped),
    }),
    defineTool({
      name: "list_pages",
      description: "List the open pages of the 夥伴: tab number, title, URL, and which one is the 目前網頁. It changes nothing on the screen.",
      annotations: { readOnlyHint: true },
      run: () => pages.list(),
    }),
  ];
}
