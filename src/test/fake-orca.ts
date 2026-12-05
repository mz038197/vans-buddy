// A fake Orca on a fake desktop for the AI 窗 tool (go_to_ai_window). It never runs the real program or moves the real cursor.
// The tree has the shape that agent-desktop gave for the real Orca on 2026-12-05: a deep chain of groups, then one group
// for each visible AI 窗, and in it the xterm input 「Terminal input」 at the terminal cursor.
import type { DesktopCommand } from "../main/buddy-tab";

interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One visible AI 窗 of the fake Orca: its cell on the screen. */
export interface FakeCell extends Bounds {
  /** The number of hidden tabs behind the visible one. Default: 0. */
  hiddenTabs?: number;
}

/** The point of the terminal cursor (the `›` line) in a cell: near the bottom left, as on the real Orca. */
export function cursorOf(cell: Bounds): Bounds {
  return { x: cell.x + 20, y: cell.y + cell.height - 72, width: 8, height: 16 };
}

/** The centre of the input of a cell: where the tool must put the real cursor. */
export function inputCentre(cell: Bounds): { x: number; y: number } {
  const b = cursorOf(cell);
  return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
}

/** A group with one child, `depth` times, as the real Orca tree has. */
function chain(depth: number, bounds: Bounds, child: object): object {
  let node = child;
  for (let i = 0; i < depth; i++) node = { role: "group", bounds, children: [node] };
  return node;
}

/**
 * A fake desktop with an Orca window in front. It answers agent-desktop commands like the real CLI (JSON `data`, or a
 * thrown error) and keeps the real cursor and the clicks.
 */
export function fakeOrca(cells: FakeCell[], opts: { window?: Bounds; open?: boolean } = {}) {
  const win = opts.window ?? { x: -8, y: -8, width: 1936, height: 1048 };
  const log: string[] = [];
  let cursor: { x: number; y: number } | null = null;
  const clicks: { x: number; y: number }[] = [];
  let ref = 0;

  const cellNode = (cell: FakeCell) => {
    const input = (b: Bounds, hidden: boolean) => ({
      role: "textfield",
      name: "Terminal input",
      subrole: "textbox",
      ref_id: `@s1:e${++ref}`,
      available_actions: ["SetValue", "ScrollTo", "SetFocus"],
      bounds: b,
      ...(hidden ? { states: ["offscreen"] } : {}),
    });
    const visible = chain(4, { ...cell, x: cell.x + 4, y: cell.y + 4 }, { role: "group", bounds: cursorOf(cell), children: [input(cursorOf(cell), false)] });
    // A hidden tab keeps its xterm in the page, with no size, so it is not on the screen.
    const hidden = Array.from({ length: cell.hiddenTabs ?? 0 }, () => chain(3, { x: 0, y: 0, width: 0, height: 0 }, input({ x: 0, y: 0, width: 0, height: 0 }, true)));
    return { role: "group", bounds: cell, children: [visible, ...hidden] };
  };

  const tree = () => {
    const page = { x: 0, y: 0, width: win.width - 16, height: win.height - 16 };
    const panes = { role: "group", bounds: { x: 220, y: 0, width: 1700, height: 1008 }, children: [{ role: "button", name: "新分頁", bounds: { x: 230, y: 4, width: 20, height: 20 } }, ...cells.map(cellNode)] };
    return { role: "window", name: "Orca", bounds: win, states: ["focused"], children: [chain(12, page, chain(5, panes.bounds, panes))] };
  };

  /** The value of `--xy X,Y` or `--xy=X,Y`. */
  const point = (args: string[]) => {
    const i = args.findIndex((a) => a === "--xy" || a.startsWith("--xy="));
    if (i < 0) throw new Error("INVALID_ARGS: --xy is required");
    const raw = args[i] === "--xy" ? args[i + 1]! : args[i]!.slice("--xy=".length);
    const [x, y] = raw.split(",").map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`INVALID_ARGS: bad --xy ${raw}`);
    return { x: x!, y: y! };
  };
  const headed = (args: string[]) => {
    if (!args.includes("--headed")) throw new Error("INVALID_ARGS: mouse commands need --headed");
  };

  const command: DesktopCommand = async (args) => {
    log.push(args.join(" "));
    const [cmd] = args;
    switch (cmd) {
      case "list-windows": {
        const app = args[args.indexOf("--app") + 1];
        const orca = { id: "w-460636", app_name: "Orca.exe", title: "Orca", bounds: win, is_focused: true, minimized: false, visible: true, pid: 4242, accessible: true };
        const code = { id: "w-1", app_name: "Code.exe", title: "vans-buddy - Visual Studio Code", bounds: win, is_focused: false, minimized: false, visible: true, pid: 1, accessible: true };
        const all = opts.open === false ? [code] : [orca, code];
        return args.includes("--app") ? all.filter((w) => w.app_name === app) : all;
      }
      case "snapshot": {
        if (args[args.indexOf("--window-id") + 1] !== "w-460636") throw new Error("WINDOW_NOT_FOUND");
        if (!args.includes("--include-bounds")) return { app: "Orca.exe", complete: true, tree: { role: "window", name: "Orca" } };
        const depth = Number(args[args.indexOf("--max-depth") + 1]);
        // The inputs are at depth 24 on the real Orca; the default depth (10) does not reach them.
        if (!(depth >= 30)) return { app: "Orca.exe", complete: false, tree: { role: "window", name: "Orca", bounds: win } };
        return { app: "Orca.exe", complete: true, snapshot_id: "s1", window: { id: "w-460636", title: "Orca" }, tree: tree() };
      }
      case "mouse-move":
        headed(args);
        cursor = point(args);
        return { moved: true };
      case "mouse-click": {
        headed(args);
        const at = point(args);
        cursor = at;
        clicks.push(at);
        return { clicked: true };
      }
      default:
        throw new Error(`fake Orca: unknown command ${args.join(" ")}`);
    }
  };

  return {
    command,
    log,
    /** Where the real cursor is, or null when the tool did not move it. */
    cursor: () => cursor,
    clicks: () => clicks,
  };
}
