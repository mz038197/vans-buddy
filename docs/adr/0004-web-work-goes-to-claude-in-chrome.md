---
status: superseded by ADR-0013, except the two exceptions
---
# 網頁的操作一律交給 Claude in Chrome

> 現在夥伴不用 Claude in Chrome。網頁用專用 Chrome 和 Agent Browser（ADR-0013）。這一份只剩下面兩個例外有效。

老師在 2026-12-03 決定，網頁的操作從 agent-desktop 改用 Claude in Chrome。原因是速度和穩定：同一個維基百科指令，Edge 加 agent-desktop 平均 54.5 秒，Chrome 加 Claude in Chrome 平均 25.7 秒。

## 仍然有效的例外

- **用 Edge**：老師說「用 Edge」時，夥伴照做，用 agent-desktop 在 Edge 裡操作，比較慢。
- **移動滑鼠**：老師要夥伴移動滑鼠時，夥伴用 agent-desktop 移動真的游標，網頁上的東西也一樣（老師在 2026-12-05 決定）。移動後的點擊也用 agent-desktop。原因是 Agent Browser 和以前的 Claude in Chrome 一樣，不會移動真的游標，學生在投影幕上看不到。
