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

// ---------- 喚醒鍵 ----------
function keyName(vk) {
  if (!vk) return "未設定";
  const named = { 0x21: "Page Up", 0x22: "Page Down", 0x1b: "Esc", 0x0d: "Enter", 0x20: "空白鍵", 0x25: "←", 0x26: "↑", 0x27: "→", 0x28: "↓", 0x74: "F5", 0xbe: "句點" };
  const extra = named[vk] ?? (vk >= 0x30 && vk <= 0x5a ? String.fromCharCode(vk) : vk >= 0x70 && vk <= 0x87 ? `F${vk - 0x6f}` : "");
  return `${extra ? extra + " " : ""}(VK ${vk})`;
}
let detecting = false;
let lastSeen = null;

// The 喚醒鍵 and the 聽寫鍵 use one detect flow. The same key cannot be both: the main process refuses it.
const KEYS = {
  wake: { label: "喚醒鍵", text: "wakeKey", get: () => window.buddy.getWakeKey(), set: (vk) => window.buddy.setWakeKey(vk) },
  dictation: { label: "聽寫鍵", text: "dictationKey", get: () => window.buddy.getDictationKey(), set: (vk) => window.buddy.setDictationKey(vk) },
};
async function showKey(which, vk) {
  const k = KEYS[which];
  if (vk === undefined) vk = await k.get();
  $(k.text).textContent = `目前的${k.label}：${keyName(vk)}`;
}
function setDetecting(on) {
  detecting = on;
  lastSeen = null;
  window.buddy.detectKey(on);
  $("detect").textContent = on ? "停止偵測" : "偵測按鍵";
  $("useKey").disabled = true;
  $("useDictationKey").disabled = true;
  $("seen").className = "";
  $("seen").textContent = on ? "偵測中…請按簡報筆上的一個按鍵。" : "";
}
window.buddy.onKeySeen((vk) => {
  if (!detecting) return;
  lastSeen = vk;
  $("seen").className = "";
  $("seen").textContent = `最近按下：${keyName(vk)}`;
  $("useKey").disabled = false;
  $("useDictationKey").disabled = false;
});
async function useSeenKey(which) {
  if (!lastSeen) return;
  const r = await KEYS[which].set(lastSeen);
  if (!r.ok) {
    // Detect mode stays on: the teacher can press another key.
    $("seen").className = "error";
    $("seen").textContent = r.error;
    return;
  }
  setDetecting(false);
  showKey(which, r.key);
}
async function clearKey(which) {
  const r = await KEYS[which].set(null);
  if (detecting) setDetecting(false);
  showKey(which, r.ok ? r.key : undefined);
}
$("detect").addEventListener("click", () => setDetecting(!detecting));
$("useKey").addEventListener("click", () => useSeenKey("wake"));
$("useDictationKey").addEventListener("click", () => useSeenKey("dictation"));
$("clearKey").addEventListener("click", () => clearKey("wake"));
$("clearDictationKey").addEventListener("click", () => clearKey("dictation"));
showKey("wake");
showKey("dictation");
// ---- 耳機鍵 ----
window.buddy.getEarphoneKey().then((on) => ($("earphoneKey").checked = on));
$("earphoneKey").addEventListener("change", async (e) => {
  e.target.checked = await window.buddy.setEarphoneKey(e.target.checked);
});
// ---- 操作畫面：cursor overlay ----
window.buddy.getCursorOverlay().then((on) => ($("cursorOverlay").checked = on));
$("cursorOverlay").addEventListener("change", async (e) => {
  e.target.checked = await window.buddy.setCursorOverlay(e.target.checked);
});
// ---- 權限開關 ----
function showPermissions(list) {
  const box = $("permissions");
  box.replaceChildren();
  for (const s of list) {
    const label = Object.assign(document.createElement("label"), { className: "check" });
    const input = Object.assign(document.createElement("input"), { type: "checkbox", checked: s.on });
    input.addEventListener("change", async () => showPermissions(await window.buddy.setPermission(s.name, input.checked)));
    label.append(input, " " + s.label);
    box.append(label);
  }
}
window.buddy.getPermissions().then(showPermissions);
// ---- 捷徑清單 ----
function shortcutRow(s = { name: "", target: "" }) {
  const row = el("div", "shortcut", "");
  const name = Object.assign(document.createElement("input"), { className: "name", value: s.name, placeholder: "名稱，例如 課程網站" });
  const target = Object.assign(document.createElement("input"), { className: "target", value: s.target, placeholder: "網址或檔案路徑" });
  const remove = Object.assign(document.createElement("button"), { textContent: "刪除" });
  remove.addEventListener("click", () => row.remove());
  row.append(name, target, remove);
  return row;
}
function showShortcuts(list) {
  $("shortcuts").replaceChildren(...list.map((s) => shortcutRow(s)));
}
$("addShortcut").addEventListener("click", () => $("shortcuts").append(shortcutRow()));
$("saveShortcuts").addEventListener("click", async () => {
  const rows = [...$("shortcuts").querySelectorAll(".shortcut")];
  const list = rows.map((r) => ({ name: r.querySelector(".name").value, target: r.querySelector(".target").value }));
  const saved = await window.buddy.setShortcuts(list);
  showShortcuts(saved);
  $("shortcutResult").textContent = `已儲存 ${saved.length} 個捷徑。`;
});
window.buddy.getShortcuts().then(showShortcuts);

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
    // A step is a tool call; a 旁白 shows in 「」.
    for (const e of r.entries) {
      const what = e.kind === "narration" ? `旁白「${e.text}」` : e.title;
      li.append(el("div", "steps", `+${secs(r.startedAt, e.at)} ${what}`));
    }
    if (r.error) li.append(el("div", "error", `錯誤：${r.error}（${secs(r.startedAt, r.finishedAt)}）`));
    else if (r.result !== undefined) li.append(el("div", "", `結果：${r.result}（${secs(r.startedAt, r.finishedAt)}）`));
    else li.append(el("div", "muted", "處理中…"));
    list.append(li);
  }
}
showHistory();
setInterval(showHistory, 1000);

// ---- 隱私模式、語音回覆、圖案 ----
const SLOTS = [
  ["main", "主圖案"],
  ["idle", "待命"],
  ["listening", "聽取中"],
  ["processing", "處理中"],
  ["confirming", "確認中"],
  ["error", "出錯"],
];
const fileName = (p) => p.split(/[\\/]/).pop();

function showLook(s) {
  $("privacyMode").checked = s.privacyMode;
  $("voiceReplies").checked = s.voiceReplies;
  const table = $("pictures");
  table.replaceChildren();
  for (const [slot, name] of SLOTS) {
    const file = slot === "main" ? s.picture : s.statePictures[slot];
    const tr = document.createElement("tr");
    const fallback = slot === "main" ? "預設（法鬥超人）" : "使用主圖案";
    tr.append(el("td", "name", name), el("td", "file", file ? fileName(file) : fallback));
    const actions = el("td", "", "");
    const pick = el("button", "", "選擇 PNG");
    pick.addEventListener("click", async () => showLook(await window.buddy.pickPicture(slot)));
    actions.append(pick);
    if (file) {
      const clear = el("button", "", "清除");
      clear.addEventListener("click", async () => showLook(await window.buddy.clearPicture(slot)));
      actions.append(clear);
    }
    tr.append(actions);
    table.append(tr);
  }
}
$("privacyMode").addEventListener("change", async (e) => showLook(await window.buddy.setOutput({ privacyMode: e.target.checked })));
$("voiceReplies").addEventListener("change", async (e) => showLook(await window.buddy.setOutput({ voiceReplies: e.target.checked })));
// The tray menu can change 隱私模式 while this window is open.
window.buddy.onSettingsChanged(showLook);
window.buddy.getLook().then(showLook);
