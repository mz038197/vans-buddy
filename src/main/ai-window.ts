// The AI 窗 tool of the 夥伴 MCP (VC-55): move the real cursor to the input of an AI 窗 in Orca, and click it when asked.
// It runs fixed agent-desktop steps through the agent-desktop command port, as the 夥伴分頁 tools do (buddy-tab.ts).
// Tests give a fake Orca (src/test/fake-orca.ts). The real port is AgentDesktop.command.
import { z } from "zod";
import { defineTool, type BuddyTool } from "./buddy-mcp";
import { centreOf, untilStopped, type Bounds, type DesktopCommand, type WindowInfo } from "./desktop-types";

/** The texts of Orca that the tool reads. Keep them in this one place: when Orca or xterm.js changes them, change them here. */
export const ORCA_TEXT = {
  app: "Orca.exe",
  /** The name of the xterm.js input of a terminal cell. It sits at the terminal cursor (the `›` line when idle). */
  input: "Terminal input",
} as const;

/** The failure reasons of the tool. The model reads them and decides what to do next. */
export const AI_WINDOW_REASON = {
  noOrca: "Orca 沒有開，所以找不到 AI 窗。請先打開 Orca。",
  noAiWindow: "Orca 裡找不到 AI 窗。",
  wrongName: (position: string | undefined, names: string[]) =>
    `${position ? `沒有「${position}」的 AI 窗。` : "有好幾個 AI 窗，要給名字。"}現在的 AI 窗：${names.join("、")}。`,
} as const;

interface Node {
  role?: string;
  name?: string;
  bounds?: Bounds;
  states?: string[];
  children?: Node[];
}
/**
 * The Orca app window to use, brought to the front. With several Orca app windows, the tool uses the top one:
 * - the focused Orca app window;
 * - else the first Orca app window that is not minimized. list-windows gives the windows in the z-order, the top
 *   window first (EnumWindows on Windows). So this is the Orca app window that the teacher saw last;
 * - else the first one. In this case, all of them are minimized.
 * When Orca is not open, the tool fails with a reason for the teacher. The cursor does not move.
 */
async function orcaAppWindow(command: DesktopCommand): Promise<WindowInfo> {
  const list = ((await command(["list-windows", "--app", ORCA_TEXT.app])) ?? []) as WindowInfo[];
  const appWindow = list.find((w) => w.is_focused) ?? list.find((w) => !w.minimized) ?? list[0];
  if (!appWindow) throw new Error(AI_WINDOW_REASON.noOrca);
  // A minimized window has no AI 窗 on the screen, and focus-window does not restore it. Restore it first: Windows
  // gives it back its last size (maximized stays maximized). Only a minimized window: restore un-maximizes the others.
  if (appWindow.minimized) await command(["restore", "--window-id", appWindow.id, "--headed"]);
  // Another window can cover Orca. --headed permits the focus change. focus-window does not move or resize the window.
  if (!appWindow.is_focused) await command(["focus-window", "--window-id", appWindow.id, "--headed"]);
  return appWindow;
}

/** An AI 窗 on the screen: its cell, and the point of its input. */
interface AiWindow {
  cell: Bounds;
  point: { x: number; y: number };
}

const onScreen = (n: Node) =>
  !!n.bounds && n.bounds.width > 0 && n.bounds.height > 0 && !n.states?.some((s) => s === "offscreen" || s === "invisible");

/**
 * The visible AI 窗 of an Orca app window. Only a 「Terminal input」 on the screen counts: a hidden tab is not an AI 窗.
 * The cell of an input is its biggest ancestor that holds no other input.
 */
async function aiWindows(command: DesktopCommand, appWindowId: string): Promise<AiWindow[]> {
  // The inputs are at depth 24 on the real Orca. The default depth (10) does not reach them.
  const data = (await command(["snapshot", "--window-id", appWindowId, "-i", "--compact", "--include-bounds", "--max-depth", "30", "--timeout-ms", "8000"])) as {
    tree?: Node;
  };
  const found: { input: Node; path: Node[] }[] = [];
  const walk = (n: Node, path: Node[]) => {
    if (n.role === "textfield" && n.name === ORCA_TEXT.input && onScreen(n)) found.push({ input: n, path });
    for (const c of n.children ?? []) walk(c, [...path, n]);
  };
  if (data?.tree) walk(data.tree, []);
  return found.map(({ input, path }) => {
    const others = found.filter((f) => f.input !== input).map((f) => f.path);
    const cell = path.find((a) => onScreen(a) && !others.some((p) => p.includes(a)))?.bounds ?? input.bounds!;
    return { cell, point: centreOf(input.bounds!) };
  });
}

/** Two spans overlap when they share more than a few pixels: cells next to each other share only their border. */
const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0) > 8;
const centre = (b: Bounds) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

/**
 * The word for one direction. Other cells on both sides give 中. Other cells only after this one give `wordAtStart`.
 * Other cells only before this one give `wordAtEnd`. No other cells give "".
 * Each item of `otherIsBefore` tells whether one other cell is before this one (left of it, or above it).
 */
function directionWord(otherIsBefore: boolean[], wordAtStart: string, wordAtEnd: string): string {
  const anyBefore = otherIsBefore.some((before) => before);
  const anyAfter = otherIsBefore.some((before) => !before);
  return anyBefore && anyAfter ? "中" : anyAfter ? wordAtStart : anyBefore ? wordAtEnd : "";
}

/** The long form of a name with one word. */
const LONG_FORM: Record<string, string> = { 左: "左邊", 中: "中間", 右: "右邊", 上: "上面", 下: "下面" };

/** Two cells are in the same row when they overlap vertically. */
const sameRow = (a: Bounds, b: Bounds) => overlap(a.y, a.y + a.height, b.y, b.y + b.height);
/** Two cells are in the same column when they overlap horizontally. */
const sameColumn = (a: Bounds, b: Bounds) => overlap(a.x, a.x + a.width, b.x, b.x + b.width);

/** The reading order of two cells: left to right in one row, then top to bottom. */
const readingOrder = (a: Bounds, b: Bounds) => (sameRow(a, b) ? centre(a).x - centre(b).x : centre(a).y - centre(b).y);

/**
 * The position name of each AI 窗 (VC-55). The first word is 左, 中 or 右 among the cells in the same row.
 * The second word is 上, 中 or 下 among the cells in the same column. Two words join, for example 左上 or 中下.
 * One word gets its long form, for example 左邊, 中間 or 上面.
 * A name that occurs more than once gets a number in reading order, for example 「中間 1」 and 「中間 2」.
 * With one AI 窗 only, it has no name ("").
 */
function positionNames(cells: Bounds[]): string[] {
  if (cells.length < 2) return cells.map(() => "");
  const names = cells.map((cell) => {
    const others = cells.filter((other) => other !== cell);
    const horizontal = directionWord(
      others.filter((other) => sameRow(cell, other)).map((other) => centre(other).x < centre(cell).x),
      "左",
      "右",
    );
    const vertical = directionWord(
      others.filter((other) => sameColumn(cell, other)).map((other) => centre(other).y < centre(cell).y),
      "上",
      "下",
    );
    return horizontal && vertical ? horizontal + vertical : LONG_FORM[horizontal || vertical] ?? "";
  });
  for (const name of new Set(names)) {
    const indexes = names.flatMap((other, index) => (other === name ? [index] : []));
    if (indexes.length < 2) continue;
    indexes.sort((a, b) => readingOrder(cells[a]!, cells[b]!));
    indexes.forEach((index, rank) => (names[index] = `${name} ${rank + 1}`));
  }
  return names;
}

/** A name with no spaces, so that 「中間2」 also matches 「中間 2」. */
const withoutSpaces = (name: string) => name.replace(/\s/g, "");

/** `--xy=X,Y`: the `=` form also takes a negative value (a screen left of or above the main screen). */
const xy = (p: { x: number; y: number }) => `--xy=${p.x},${p.y}`;

/** Move the real cursor to the input of an AI 窗, and click there when `click` is true. Returns the text for Claude Code. */
export async function goToAiWindow(command: DesktopCommand, position: string | undefined, click: boolean): Promise<string> {
  const appWindow = await orcaAppWindow(command);
  const all = await aiWindows(command, appWindow.id);
  if (all.length === 0) throw new Error(AI_WINDOW_REASON.noAiWindow);
  const names = positionNames(all.map((aiWindow) => aiWindow.cell));
  // With one AI 窗 the name does not matter: there is only one place to go.
  const wanted = withoutSpaces(position ?? "");
  const targetIndex = all.length === 1 ? 0 : wanted ? names.findIndex((name) => withoutSpaces(name) === wanted) : -1;
  const target = all[targetIndex];
  if (!target) throw new Error(AI_WINDOW_REASON.wrongName(position, names));
  const name = names[targetIndex] ? `「${names[targetIndex]}」的 ` : "";
  await command(["mouse-move", xy(target.point), "--headed"]);
  if (click) await command(["mouse-click", xy(target.point), "--headed"]);
  return click ? `已切到${name}AI 窗。` : `游標已移到${name}AI 窗。`;
}

export function aiWindowTools(command: DesktopCommand): BuddyTool[] {
  return [
    defineTool({
      name: "go_to_ai_window",
      description:
        "Move the real cursor to the input of an AI 窗 (a visible terminal cell in Orca), so that the class sees it. " +
        "With click, click there too, so that the AI 窗 takes the focus and the next 聽寫 types into it. Use it for " +
        "「移到…的 AI 窗」 (no click) and for 「切到…」「點…」「…並按下」 (click), not desktop_find. Orca does not have to be in front: the tool brings it to the front. " +
        "The names follow the layout on the screen: 左上, 左下, 右上, 右下, 左邊, 中間, 右邊, 上面, 下面, and so on. " +
        "A name that occurs more than once has a number in reading order, for example 中間 1 and 中間 2. " +
        "With one AI 窗, leave the position out. A wrong name fails with the names that exist now: choose again.",
      inputSchema: {
        position: z.string().min(1).optional().describe("The position name of the AI 窗, for example 左上 or 右邊. Leave it out when there is one AI 窗"),
        click: z.boolean().optional().describe("Click the input after the move. Default: false (only move the cursor)"),
      },
      run: async ({ position, click }, { stopped }) => goToAiWindow(untilStopped(command, stopped), position, click ?? false),
    }),
  ];
}
