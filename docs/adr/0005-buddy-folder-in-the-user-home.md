# 夥伴資料夾放在使用者目錄的 `.vansbuddy`

夥伴的所有資料都放在 `~/.vansbuddy`（老師在 2026-12-04 決定），讓老師只要記得一個地方。最上層放老師會碰到的檔案：`settings.json`、`api-key.bin`、`buddy.log`。Claude Code 的工作資料夾是 `~/.vansbuddy/workspace`，Electron 的快取和內部資料（`userData`）在 `~/.vansbuddy/electron`。位置固定，不能用設定或環境變數改。

工作資料夾不是 repo 根目錄。repo 根目錄的 `CLAUDE.md`、`AGENTS.md` 和 `.claude/skills` 是給開發夥伴的 agent 用的。夥伴用 bypassPermissions 執行 Claude Code。如果 cwd 在 repo 裡，它會把開發規則當成自己的規則。它也能直接改原始碼。安裝到教室電腦後，也沒有 repo。

`workspace/.claude/skills` 放老師的技能，由老師直接管理。資料夾不存在時，app 在啟動時建立一個空的資料夾，但不寫入也不覆寫裡面的檔案。`workspace/CLAUDE.md` 由 app 管理，每次啟動都覆寫。

## Considered Options

- **留在 `AppData\Roaming\vans-buddy`**（Electron 的預設）：符合 Windows 慣例，但老師找不到，也會忘記設定和技能分在哪裡。
- **工作資料夾放在 repo 根目錄**：見上面的理由。
- **技能放在 repo，啟動時複製到工作資料夾**：有版本控制，但老師要記兩個地方，在上課現場也不能直接改。

## Consequences

- 實測 claude-agent-acp 0.113.0（`settingSources: ["project", "local"]`，工作資料夾在使用者目錄下）：工作資料夾的 `.claude/skills` 和 `CLAUDE.md` 都會載入；老師自己的 `~/.claude/skills` 不會載入。
- 第一次啟動時，如果 `~/.vansbuddy/settings.json` 不存在，夥伴從舊的 `AppData\Roaming\vans-buddy` 複製它。其他舊資料不搬，app 也不刪舊資料夾。
- 舊的 `api-key.bin` 不搬：它用舊 `Local State` 裡的金鑰加密，新的 `electron` 資料夾解不開。老師要在設定視窗重新輸入一次。
- `electron` 資料夾可能有幾百 MB。備份或同步夥伴資料夾時，請排除它。
