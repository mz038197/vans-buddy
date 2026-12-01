const SOURCE_TEXT = {
  env: "目前使用環境變數 VCR_API_KEY。環境變數優先於這裡輸入的金鑰。",
  stored: "目前使用這台電腦上加密儲存的金鑰。",
  none: "還沒有金鑰。請輸入 Classroom API Key。",
};
const $ = (id) => document.getElementById(id);

async function showSource() {
  $("source").textContent = SOURCE_TEXT[await window.buddy.getKeySource()] ?? "";
}

$("save").addEventListener("click", async () => {
  const key = $("key").value.trim();
  if (!key) return;
  const r = await window.buddy.saveKey(key);
  $("key").value = "";
  $("result").textContent = r.ok ? "已加密儲存。" : r.error;
  $("result").className = r.ok ? "" : "error";
  showSource();
});

showSource();

// ---- 指令紀錄 ----
const time = (ms) => new Date(ms).toLocaleTimeString("zh-TW", { hour12: false });
const secs = (from, to) => `${((to - from) / 1000).toFixed(1)} 秒`;
const el = (tag, className, text) => Object.assign(document.createElement(tag), { className, textContent: text });

async function showHistory() {
  const records = await window.buddy.getHistory();
  const list = $("history");
  list.replaceChildren();
  if (!records.length) list.append(el("li", "muted", "還沒有指令。"));
  for (const r of records) {
    const li = el("li", "", "");
    li.append(el("div", "", `${time(r.startedAt)}「${r.text}」`));
    for (const s of r.steps) li.append(el("div", "steps", `+${secs(r.startedAt, s.at)} ${s.title}`));
    if (r.error) li.append(el("div", "error", `錯誤：${r.error}（${secs(r.startedAt, r.finishedAt)}）`));
    else if (r.result !== undefined) li.append(el("div", "", `結果：${r.result}（${secs(r.startedAt, r.finishedAt)}）`));
    else li.append(el("div", "muted", "處理中…"));
    list.append(li);
  }
}
showHistory();
setInterval(showHistory, 1000);
