# 權限開關用 ask 規則

> 這一份原本也決定保留 Claude in Chrome。ADR-0013 改成不用它。

權限開關關掉時，夥伴在工作資料夾的 `.claude/settings.local.json` 寫入 `ask` 規則，不寫 `deny` 規則。夥伴用 bypassPermissions 模式執行 Claude Code。在這個模式下，`ask` 規則還是會送出 `session/request_permission`，夥伴把它變成確認點，老師同意就允許這一次。`deny` 規則會直接擋掉工具，老師沒有機會臨時允許。

## Considered Options

- **`deny` 規則**：最簡單，但被關掉的能力完全不能用，不符合 spec #9「可以臨時允許一次」的要求。

## Consequences

- 權限開關只寫在夥伴自己的工作資料夾，不改老師的 `~/.claude`。
- 每個開關對應的規則在 `src/core/permissions.ts` 的 `SWITCH_RULES`。「瀏覽器」管 Agent Browser 和夥伴 MCP 的網頁工具（`open_page`、`show_page`、`list_pages`）。例外：`open_file` 在專用 Chrome 打開 HTML 檔時，不受這個開關管。「上網」只管 `WebSearch` 和 `WebFetch`。
