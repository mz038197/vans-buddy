// What each agent read of the windows and the web pages, so that the 工具關卡 knows what 「點 e5」 clicks (ADR 0012).
import { inPage, PAGE, pageRef, showsPage } from "./page-steps";
import type { StepInput } from "./step-check";

const CHROME = "mcp__claude-in-chrome__";
const DESKTOP = "mcp__agent-desktop__";
/** A long day has many snapshots. The oldest names go first. */
const MAX_NAMES = 20_000;
/** The fields of a tool that point at something. */
const REFS = ["ref_id", "ref"];

const desktopKey = (by: string, ref: string) => `${by}|desktop|${ref}`;
/** Agent Browser gives each element its own number, also in another tab. */
const pageKey = (by: string, ref: string) => `${by}|page|${ref}`;
/** An element without a name of its own: the words in it. */
const pageWordsKey = (by: string, ref: string) => `${by}|page words|${ref}`;
const dialogKey = (by: string) => `${by}|dialog`;
const tabKey = (tab: unknown) => `|tab ${String(tab)}|`;

export class ElementNames {
  /** "": it has no name, or one number had two names. */
  private readonly names = new Map<string, string>();

  /** A tool gave a result. `by`: the subagent that called it. */
  learn(by: string, tool: string, input: StepInput, response: unknown): void {
    if (tool.startsWith(DESKTOP)) for (const text of textsOf(response)) this.learnWindow(by, text);
    if (showsPage(tool)) this.names.delete(dialogKey(by)); // Another page, or it was away.
    if (inPage(tool)) return this.learnPage(by, response);
    if (!tool.startsWith(CHROME)) return;
    const tab = tabKey(input.tabId);
    if (tool === `${CHROME}navigate`) return this.forget((key) => key.includes(tab));
    if (tool !== `${CHROME}read_page` && tool !== `${CHROME}find`) return;
    const found = new Map<string, string>();
    for (const line of textsOf(response).flatMap((text) => text.split("\n"))) {
      const one = elementOfLine(line);
      if (one) found.set(one.ref, found.has(one.ref) && found.get(one.ref) !== one.name ? "" : one.name);
    }
    // A page gives its numbers again after a change. So what the others read before this can be wrong now.
    this.forget((key) => key.includes(tab) && !key.startsWith(`${by}|`));
    for (const [ref, name] of found) this.set(by + tab + ref, name);
  }

  /** The name of what this step points at. undefined: it points at nothing, or nobody knows. */
  of(by: string, tool: string, input: StepInput): string | undefined {
    if (tool === `${PAGE}dialog_accept`) return this.names.get(dialogKey(by));
    if (inPage(tool)) {
      const ref = pageRef(input.selector) ?? "";
      return this.names.get(pageKey(by, ref)) ?? this.names.get(pageWordsKey(by, ref));
    }
    const ref = REFS.map((field) => input[field]).find((value) => typeof value === "string");
    if (ref === undefined) return undefined;
    return this.names.get(tool.startsWith(CHROME) ? `${by}${tabKey(input.tabId)}${String(ref)}` : desktopKey(by, String(ref)));
  }

  private learnPage(by: string, response: unknown) {
    const { hasDialog, message, snapshot, observation } = pageAnswer(response);
    // The next dialog can ask something else.
    this.names.delete(dialogKey(by));
    if (hasDialog === true && typeof message === "string") this.set(dialogKey(by), message);
    // A step with `observe` gives the whole page, or only the lines that are different now.
    const after = observation?.snapshot;
    for (const text of [snapshot, after?.tree]) if (typeof text === "string") this.learnElements(by, text, true);
    if (!after?.treeChange) return;
    // The lines do not tell all words that are in an element now, or whose words changed. So an element without a name of its own must be read again.
    this.forget((key) => key.startsWith(pageWordsKey(by, "")));
    this.learnElements(by, after.treeChange.lines?.join("\n") ?? "", false);
  }

  /** `whole`: the text has all the words that are in its elements. */
  private learnElements(by: string, text: string, whole: boolean) {
    for (const [ref, { name, words }] of elementsOfPage(text)) {
      this.names.delete(pageKey(by, ref));
      this.names.delete(pageWordsKey(by, ref));
      if (name) this.set(pageKey(by, ref), name);
      else if (whole) this.set(pageWordsKey(by, ref), words);
    }
  }

  private learnWindow(by: string, text: string) {
    let result: unknown;
    try {
      result = JSON.parse(text);
    } catch {
      return;
    }
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node || typeof node !== "object") return;
      const { ref_id: ref, name } = node as Record<string, unknown>;
      // A group or a cell often has no name of its own. The words in it tell what it is.
      if (typeof ref === "string") this.set(desktopKey(by, ref), typeof name === "string" && name ? name : namesIn(node).join(" "));
      Object.values(node).forEach(walk);
    };
    walk(result);
  }

  private set(key: string, name: string) {
    this.names.delete(key);
    this.names.set(key, name);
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
function elementOfLine(line: string): { ref: string; name: string } | null {
  const inPage = /^\s*(.*?)\s*\[(ref_\d+)\](.*)$/.exec(line);
  const found = inPage ? null : /^[\s-]*(ref_\d+)\s*[:：]\s*(.+)$/.exec(line);
  if (!inPage && !found) return null;
  const [ref, words] = inPage ? [inPage[2], inPage[1] + inPage[3]] : [found![1], found![2]];
  return { ref, name: /"(.*?)"/.exec(words)?.[1] ?? "" };
}

/** The parts of an Agent Browser result that tell what is in the page. */
interface PageAnswer {
  hasDialog?: unknown;
  message?: unknown;
  snapshot?: unknown;
  observation?: { snapshot?: { tree?: unknown; treeChange?: { lines?: string[] } } };
}

/** Claude Code gives the hook the JSON of the tool (its structuredContent), not the text that the tool also has. */
function pageAnswer(response: unknown): PageAnswer {
  try {
    const { response: answer } = JSON.parse(textsOf(response).join("\n")) as { response?: { data?: PageAnswer | null } };
    return answer?.data ?? {};
  } catch {
    return {}; // Nobody read anything, so the 工具關卡 lets no click run.
  }
}

/**
 * `- button "送出" [ref=e3]` in a snapshot of Agent Browser. A `div` that takes clicks can have no name of its own. Then the words in the lines under it tell what it is:
 * `- generic [ref=e7] clickable` and under it `  - StaticText "送出"`.
 */
function elementsOfPage(text: string): Map<string, { name: string; words: string }> {
  const found = new Map<string, { name: string; words: string }>();
  /** The elements without a name that the line is in. */
  let open: { depth: number; element: { words: string } }[] = [];
  for (const line of text.split("\n")) {
    const parts = /^(\s*)- [^\s"[]+(?: "((?:[^"\\]|\\.)*)")?(.*)$/.exec(line);
    if (!parts) continue;
    const [depth, name, rest] = [parts[1]!.length, parts[2], parts[3]!];
    open = open.filter((one) => one.depth < depth);
    if (name) for (const { element } of open) element.words = `${element.words} ${name}`.trim();
    const ref = /^\s*\[(?:[^\]"]*[\s,])?ref=(e\d+)[\],]/.exec(rest)?.[1];
    if (!ref) continue;
    const element = { name: name ?? "", words: "" };
    found.set(ref, element);
    if (!name) open.push({ depth, element });
  }
  return found;
}

/** The texts in the result of an MCP tool. */
function textsOf(response: unknown): string[] {
  if (typeof response === "string") return [response];
  if (Array.isArray(response)) return response.flatMap(textsOf);
  if (!response || typeof response !== "object") return [];
  const { text, content } = response as { text?: unknown; content?: unknown };
  return [...(typeof text === "string" ? [text] : []), ...textsOf(content)];
}
