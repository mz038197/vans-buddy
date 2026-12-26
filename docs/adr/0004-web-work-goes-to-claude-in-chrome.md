---
status: accepted, amended by ADR-0010 and ADR-0012
---
# 網頁的操作一律交給 Claude in Chrome

> 分頁群組：ADR-0010 改成每個 session 一個，ADR-0012 又改回每個對話一個。

夥伴所有網頁的操作（打開網址、搜尋、點擊、填表、讀網頁）都在夥伴分頁裡用 Claude in Chrome 做；agent-desktop 只做 Windows 程式和瀏覽器以外的視窗（老師在 2026-12-03 決定）。這一條取代 ADR-0003 裡「網頁的操作可以用 Claude in Chrome」：從「可以」改成「一律」。原因是速度和穩定：同一個維基百科指令，Edge 加 agent-desktop 平均 54.5 秒（47.9–61.2），Chrome 加 Claude in Chrome 平均 25.7 秒（24.8–26.4），步數從 17–19 步降到 9 步。

老師自己開的分頁，Claude in Chrome 看不到。夥伴用 agent-desktop 在那個分頁按右鍵「將分頁加入群組」，把它加進夥伴的群組，再用 Claude in Chrome 操作；這樣保留老師的登入和填到一半的內容。加入群組、把 Chrome 和夥伴分頁拉到前面這兩件固定的事，做成夥伴工具，不讓模型一步一步做。

## Considered Options

- **繼續用 agent-desktop 操作瀏覽器**：一種工具就夠，但慢一倍，每次的時間也差很多。
- **老師的分頁在夥伴群組裡重新打開同一個網址**：簡單，但失去登入和填到一半的內容。
- **用拖的把分頁拖進群組**：要算座標，分頁多或窄時容易拖錯；右鍵選單可以用文字點選。
- **用 Chrome 擴充 API 或 DevTools 協定加入群組**：夥伴沒有自己的擴充功能，老師的 Chrome 也沒有開 DevTools 埠，所以不可行。

## Consequences

- 老師說「用 Edge」時，夥伴照做，用 agent-desktop 在 Edge 裡操作，比較慢。
- 擴充功能沒連上時，夥伴退回 `open_url`、`web_search` 和 agent-desktop。
- 加入群組的工具依賴 Chrome 繁體中文介面的選單文字；Chrome 換語言或改版時，工具要跟著改。工具失敗時，模型自己用 agent-desktop 做。
- Claude in Chrome 的工具說明要模型做完就關分頁；夥伴的規則蓋過它，做完不關夥伴分頁。
- 夥伴把分頁從自己的舊 Claude 群組（例如「✅Claude」）移出時，如果那是群組的最後一個分頁，夥伴刪除這個空的舊群組；刪除會同步到所有已登入的裝置。夥伴從不刪除老師自己的群組（老師在 2026-12-03 決定）。
- Claude in Chrome 的群組名稱會隨狀態改變（「Claude」「⌛Claude」「✅Claude」），舊的群組也可能還叫「Claude」，所以名稱認不出哪一個是現在的群組。夥伴在每個對話把自己的群組改名成「夥伴 時:分」；改名時短暫用到剪貼簿，用完放回老師的文字（老師在 2026-12-03 決定）。
- 例外：老師要夥伴移動滑鼠時，夥伴用 agent-desktop 移動真的游標，網頁上的東西也一樣，因為 Claude in Chrome 不會移動真的游標，學生在投影幕上看不到（老師在 2026-12-05 決定）。移動後的點擊也用 agent-desktop。
