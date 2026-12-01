# 保留 Claude in Chrome，權限開關用 ask 規則

夥伴除了 agent-desktop（ADR-0002），也用 `--chrome` 打開 Claude in Chrome（老師在 2026-12-01 決定）。實測 claude-agent-acp 0.113.0：在 ACP 的選項加上 `extraArgs: { chrome: null }`，Claude Code 就有 18 個 `mcp__claude-in-chrome__*` 工具；沒有這個選項就一個也沒有。網頁的操作可以用 DOM 層的 Claude in Chrome，Windows 程式的操作用 agent-desktop。設定視窗的「瀏覽器」開關控制它。

權限開關關掉時，夥伴在工作資料夾的 `.claude/settings.local.json` 寫入 `ask` 規則，不寫 `deny` 規則。夥伴用 bypassPermissions 模式執行 Claude Code。在這個模式下，`ask` 規則還是會送出 `session/request_permission`，夥伴把它變成確認點，老師同意就允許這一次。`deny` 規則會直接擋掉工具，老師沒有機會臨時允許。

## Considered Options

- **只用 agent-desktop 操作瀏覽器**：少一個工具來源，但讀取一個 Chrome 視窗要大約 1.8 秒，網頁內容也不如 DOM 準確。
- **`deny` 規則**：最簡單，但被關掉的能力完全不能用，不符合 spec #9「可以臨時允許一次」的要求。

## Consequences

- Claude in Chrome 需要老師的 Chrome 裝好擴充功能。不能用時，Claude Code 只是沒有這些工具，夥伴照常工作。
- 權限開關只寫在夥伴自己的工作資料夾，不改老師的 `~/.claude`。
- 每個開關對應的規則在 `src/core/permissions.ts` 的 `SWITCH_RULES`。夥伴 MCP 中會上網的工具（`open_url`、`web_search`）也算「上網」。
