---
status: accepted, amended by ADR-0008, ADR-0010 and ADR-0012
---
# 用 ACP 接 Claude Code 當夥伴的大腦

夥伴不自己寫 agent 迴圈，也不用 LangChain、Vercel AI SDK 或 Orca bot。它用 ACP（Agent Client Protocol，`@agentclientprotocol/claude-agent-acp`）連接一個一直開著的 Claude Code，使用老師自己的 Claude 帳號。實測同一個 session 內一次回答只要 1.1–1.6 秒，跟自己寫的迴圈差不多。Claude Code 已經有 context 壓縮、對話延續、進度事件（`session/update`）和權限請求（`session/request_permission`），夥伴只要負責外觀、喚醒鍵、轉錄和顯示。

## Considered Options

- **自己寫的迴圈**（直接呼叫 router 的 `/v1/chat/completions`）：做成了 prototype，單一動作大約 2.5–3 秒。但長時間的工作要自己處理 context 長度、錯誤恢復和進度，程式會越來越多。Prototype 留在 VansPod 的 `prototype/voice-desk` 分支。
- **Orca bot（從 Slack 喚醒）**：不用寫程式，但每次訊息都要喚醒一個新的回合，進度和確認點也都在 Orca 或 Slack 裡，夥伴看不到。

## Consequences

- 會用到老師的 Claude 訂閱額度，模型不經過 router。只有轉錄走 router 的 `vcr-auto`。
- Claude Code 啟動要大約 20 秒，所以夥伴有「準備中」的狀態。
- （ADR-0012 改了這一點：新版由組長問老師，並登記老師的同意，不用 `ask_teacher`。工具關卡也會擋。新版的規則不在 `CLAUDE.md`，由夥伴在開始 session 時給。）確認點只靠 `CLAUDE.md` 的指示和 `ask_teacher` 工具，因為權限預設全部開啟，Claude Code 幾乎不會送出權限請求。
