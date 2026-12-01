// The 捷徑清單 in a 指令: when the teacher says a shortcut name, Claude Code gets its target with the 指令.
// This saves one tool call (list_shortcuts), so 「打開課程網站」 is one step.

/** One entry of the 捷徑清單: a name the teacher says, and a URL or a file path. */
export interface Shortcut {
  name: string;
  target: string;
}

const normalize = (s: string) => s.replace(/\s+/g, "").toLowerCase();

/** A note for Claude Code about the shortcuts named in `text`, or null when it names none. */
export function shortcutHint(text: string, shortcuts: readonly Shortcut[]): string | null {
  const said = normalize(text);
  const named = shortcuts.filter((s) => normalize(s.name) && said.includes(normalize(s.name)));
  if (!named.length) return null;
  return [
    "（夥伴附註：這個指令提到老師的捷徑清單。請直接打開對應的目標，不要搜尋。）",
    ...named.map((s) => `${s.name} → ${s.target}`),
  ].join("\n");
}
