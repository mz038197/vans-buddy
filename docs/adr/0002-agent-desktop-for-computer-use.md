# 用 agent-desktop 做 computer use

夥伴操作畫面的能力，來自 agent-desktop（Vercel Labs）的 MCP server，不用 Claude Code 內建的 computer use，不用 Orca computer，也不自己寫 UI Automation。Claude Code CLI 內建的 computer use 不支援 Windows，也不能在 `-p` 或 ACP 下使用。agent-desktop 是原生程式，透過 Windows UI Automation 讀取元素，在背景操作。在老師的電腦上，列出程式只要 86 ms，Orca CLI 要 1590 ms。`desk.ps1` 只留下全域喚醒鍵的 hook，因為 agent-desktop 沒有這個功能。

## Consequences

- 讀取一個 Chrome 視窗大約要 1.8 秒，資料有 4.8 萬個字元，所以 `CLAUDE.md` 要求先讀骨架（`--skeleton`），再只讀需要的區域（`--root`）。
- 第一版的網頁操作也走 agent-desktop。如果太慢或不準，再加入 agent-browser（DOM 層）。
- 後來另外保留 Claude in Chrome 給網頁操作，見 ADR-0003。
