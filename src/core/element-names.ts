// What each agent read of the windows and the web pages, so that the 工具關卡 knows what 「點 e5」 clicks (ADR 0012).
import type { StepInput } from "./step-check";

interface Element {
  /** The name only. "" when it has none. */
  name: string;
  /** With its role, for the small model. */
  label: string;
  window?: string;
}

const CHROME = "mcp__claude-in-chrome__";
const DESKTOP = "mcp__agent-desktop__";
/** A long day has many snapshots. The oldest names go first. */
const MAX_NAMES = 20_000;
const MAX_LABEL = 200;
/** The fields of a tool that point at something. */
const REFS = ["ref_id", "ref"];
const POINTS = ["coordinate", "start_coordinate", "xy", "from", "from_xy", "to", "to_xy"];

const desktopKey = (by: string, ref: string) => `${by}|desktop|${ref}`;
const tabKey = (tab: unknown) => `|tab ${String(tab)}|`;

export class ElementNames {
  /** null: one number had two names. */
  private readonly names = new Map<string, Element | null>();
  /** The address of each tab, as Claude Code opened it. */
  private readonly pages = new Map<string, string>();
  /** The desktop window that each agent read or chose last. */
  private readonly windows = new Map<string, string>();

  /** A tool gave a result. `by`: the subagent that called it. */
  learn(by: string, tool: string, input: StepInput, response: unknown): void {
    if (tool === `${DESKTOP}desktop_focus_window` || tool === `${DESKTOP}desktop_launch`) this.windows.set(by, String(input.title ?? input.app));
    else if (tool.startsWith(DESKTOP)) for (const text of textsOf(response)) this.learnWindow(by, text);
    if (!tool.startsWith(CHROME)) return;
    const tab = tabKey(input.tabId);
    if (tool === `${CHROME}navigate`) {
      this.forget((key) => key.includes(tab));
      this.pages.set(tab, String(input.url));
      return;
    }
    if (tool !== `${CHROME}read_page` && tool !== `${CHROME}find`) return;
    const found = new Map<string, Element | null>();
    for (const line of textsOf(response).flatMap((text) => text.split("\n"))) {
      const one = elementOfLine(line);
      if (one) found.set(one.ref, found.has(one.ref) && found.get(one.ref)?.label !== one.label ? null : one);
    }
    // A page gives its numbers again after a change. So what the others read before this can be wrong now.
    this.forget((key) => key.includes(tab) && !key.startsWith(`${by}|`));
    for (const [ref, element] of found) this.set(by + tab + ref, element && { ...element, window: this.pages.get(tab) });
  }

  /** What this step points at. undefined: it points at nothing. null: nobody knows. */
  of(by: string, tool: string, input: StepInput): Element | null | undefined {
    const ref = REFS.map((field) => input[field]).find((value) => typeof value === "string");
    if (ref !== undefined) return this.names.get(tool.startsWith(CHROME) ? `${by}${tabKey(input.tabId)}${String(ref)}` : desktopKey(by, String(ref))) ?? null;
    return POINTS.some((field) => input[field] !== undefined) ? null : undefined;
  }

  /** The window or the page where a step probably happens, when its element does not tell it. */
  lastWindow(by: string, tool: string, input: StepInput): string | undefined {
    if (tool.startsWith(CHROME)) return this.pages.get(tabKey(input.tabId));
    return tool.startsWith(DESKTOP) ? this.windows.get(by) : undefined;
  }

  private learnWindow(by: string, text: string) {
    let result: { data?: { window?: { title?: unknown } } } | null;
    try {
      result = JSON.parse(text);
    } catch {
      return;
    }
    const title = result?.data?.window?.title;
    const window = typeof title === "string" ? title : undefined;
    if (window !== undefined) this.windows.set(by, window);
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node || typeof node !== "object") return;
      const { ref_id: ref, role, name } = node as Record<string, unknown>;
      if (typeof ref === "string") {
        // A group or a cell often has no name of its own. The words in it tell what it is.
        const words = typeof name === "string" && name ? name : namesIn(node).join(" ");
        this.set(desktopKey(by, ref), { name: words, label: `${String(role)}「${words}」`.slice(0, MAX_LABEL), window });
      }
      Object.values(node).forEach(walk);
    };
    walk(result);
  }

  private set(key: string, element: Element | null) {
    this.names.delete(key);
    this.names.set(key, element);
    if (this.names.size > MAX_NAMES) this.names.delete(this.names.keys().next().value!);
  }
  private forget(old: (key: string) => boolean) {
    for (const key of [...this.names.keys()]) if (old(key)) this.names.delete(key);
  }
}

/** The names of all that is inside a node. */
function namesIn(node: object): string[] {
  const { children } = node as { children?: unknown };
  if (!Array.isArray(children)) return [];
  return children.flatMap((child) => (child && typeof child === "object" ? [...(typeof child.name === "string" && child.name ? [child.name] : []), ...namesIn(child)] : []));
}

/** `button "送出" [ref_2] type="submit"` from read_page, or `- ref_2: button "送出" (the submit button)` from find. */
function elementOfLine(line: string): (Element & { ref: string }) | null {
  const inPage = /^\s*(.*?)\s*\[(ref_\d+)\](.*)$/.exec(line);
  const found = inPage ? null : /^[\s-]*(ref_\d+)\s*[:：]\s*(.+)$/.exec(line);
  if (!inPage && !found) return null;
  const label = (inPage ? inPage[1] + inPage[3] : found![2]).trim().slice(0, MAX_LABEL);
  return { ref: inPage ? inPage[2] : found![1], name: /"(.*?)"/.exec(label)?.[1] ?? "", label };
}

/** The texts in the result of an MCP tool. */
function textsOf(response: unknown): string[] {
  if (typeof response === "string") return [response];
  if (Array.isArray(response)) return response.flatMap(textsOf);
  if (!response || typeof response !== "object") return [];
  const { text, content } = response as { text?: unknown; content?: unknown };
  return [...(typeof text === "string" ? [text] : []), ...textsOf(content)];
}
