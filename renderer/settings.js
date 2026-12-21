// The text of this window comes from the main process (src/core/text.ts).
// It is set before the first load below; the event handlers run later.
let T = null;
/** `{name}` in a text → the value. */
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, name) => String(values[name]));
const $ = (id) => document.getElementById(id);

async function showSource() {
  $("source").textContent = T.keySource[await window.buddy.getKeySource()] ?? "";
}

$("save").addEventListener("click", async () => {
  const key = $("key").value.trim();
  if (!key) return;
  const r = await window.buddy.saveKey(key);
  $("key").value = "";
  $("result").textContent = r.ok ? T.keySaved : r.error;
  $("result").className = r.ok ? "" : "error";
  showSource();
  showLiveUsage();
});


// ---------- 喚醒鍵 ----------
function keyName(vk) {
  if (!vk) return T.noWakeKey;
  const named = { 0x21: "Page Up", 0x22: "Page Down", 0x1b: "Esc", 0x0d: "Enter", 0x20: T.keyNames.space, 0x25: "←", 0x26: "↑", 0x27: "→", 0x28: "↓", 0x74: "F5", 0xbe: T.keyNames.period };
  const extra = named[vk] ?? (vk >= 0x30 && vk <= 0x5a ? String.fromCharCode(vk) : vk >= 0x70 && vk <= 0x87 ? `F${vk - 0x6f}` : "");
  return `${extra ? extra + " " : ""}(VK ${vk})`;
}
let detecting = false;
let lastSeen = null;

async function showKey(vk) {
  if (vk === undefined) vk = await window.buddy.getWakeKey();
  $("wakeKey").textContent = fill(T.wakeKey, { key: keyName(vk) });
}
function setDetecting(on) {
  detecting = on;
  lastSeen = null;
  window.buddy.detectKey(on);
  $("detect").textContent = on ? T.stopDetect : T.detect;
  $("useKey").disabled = true;
  $("seen").className = "";
  $("seen").textContent = on ? T.detecting : "";
}
window.buddy.onKeySeen((vk) => {
  if (!detecting) return;
  lastSeen = vk;
  $("seen").className = "";
  $("seen").textContent = fill(T.lastSeen, { key: keyName(vk) });
  $("useKey").disabled = false;
});
async function useSeenKey() {
  if (!lastSeen) return;
  const key = await window.buddy.setWakeKey(lastSeen);
  setDetecting(false);
  showKey(key);
}
async function clearKey() {
  const key = await window.buddy.setWakeKey(null);
  if (detecting) setDetecting(false);
  showKey(key);
}
$("detect").addEventListener("click", () => setDetecting(!detecting));
$("useKey").addEventListener("click", useSeenKey);
$("clearKey").addEventListener("click", clearKey);
// ---- 新版（通話） ----
$("newVersion").addEventListener("change", async (e) => {
  e.target.checked = await window.buddy.setNewVersion(e.target.checked);
  showLiveUsage();
});
/** Only the newest answer counts: the teacher can change the switch or the key before the router answers. */
let usageAsked = 0;
async function showLiveUsage() {
  const asked = ++usageAsked;
  $("liveUsage").textContent = $("newVersion").checked ? T.html.loading : "";
  const text = await window.buddy.getLiveUsage();
  if (asked === usageAsked) $("liveUsage").textContent = text;
}
$("callVoice").addEventListener("change", async (e) => {
  e.target.value = await window.buddy.setCallVoice(e.target.value);
});
// ---- 耳機鍵 ----
$("earphoneKey").addEventListener("change", async (e) => {
  e.target.checked = await window.buddy.setEarphoneKey(e.target.checked);
});
// ---- 操作畫面：cursor overlay ----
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
// ---- 呼叫詞與結尾口令 ----
function showHeardWords(words) {
  $("callWords").value = words.callWords.join(", ");
  $("endSend").value = words.endPhrases.send.join(", ");
  $("endNewLine").value = words.endPhrases.newLine.join(", ");
  $("endClear").value = words.endPhrases.clear.join(", ");
}
$("saveHeardWords").addEventListener("click", async () => {
  const r = await window.buddy.setHeardWords({
    callWords: $("callWords").value,
    send: $("endSend").value,
    newLine: $("endNewLine").value,
    clear: $("endClear").value,
  });
  if (r.ok) showHeardWords(r.words);
  $("heardWordsResult").textContent = r.ok ? T.heardWordsSaved : r.error;
  $("heardWordsResult").className = r.ok ? "" : "error";
});
// ---- 捷徑清單 ----
function shortcutRow(s = { name: "", target: "" }) {
  const row = el("div", "shortcut", "");
  const name = Object.assign(document.createElement("input"), { className: "name", value: s.name, placeholder: T.shortcutName });
  const target = Object.assign(document.createElement("input"), { className: "target", value: s.target, placeholder: T.shortcutTarget });
  const remove = Object.assign(document.createElement("button"), { textContent: T.remove });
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
  $("shortcutResult").textContent = fill(T.shortcutsSaved, { count: saved.length });
});

// ---- 指令紀錄 ----
const time = (ms) => new Date(ms).toLocaleTimeString("zh-TW", { hour12: false });
const secs = (from, to) => fill(T.seconds, { seconds: ((to - from) / 1000).toFixed(1) });
const el = (tag, className, text) => Object.assign(document.createElement(tag), { className, textContent: text });

async function showHistory() {
  const records = await window.buddy.getHistory();
  const list = $("history");
  list.replaceChildren();
  if (!records.length) list.append(el("li", "muted", T.noCommands));
  for (const r of records) {
    const li = el("li", "", "");
    li.append(el("div", "", `${time(r.startedAt)}「${r.text}」`));
    // A step is a tool call; a 旁白 and a 補充 show in 「」.
    const additions = (r.additions ?? []).map((a) => ({ kind: "addition", ...a }));
    for (const e of [...r.entries, ...additions].sort((a, b) => a.at - b.at)) {
      const what = e.kind === "step" ? e.title : fill(T[e.kind], { text: e.text });
      li.append(el("div", "steps", `+${secs(r.startedAt, e.at)} ${what}`));
    }
    if (r.error) li.append(el("div", "error", fill(T.error, { error: r.error, time: secs(r.startedAt, r.finishedAt) })));
    else if (r.result !== undefined) li.append(el("div", "", fill(T.result, { result: r.result, time: secs(r.startedAt, r.finishedAt) })));
    else li.append(el("div", "muted", T.working));
    list.append(li);
  }
}

// ---- 隱私模式、語音回覆、圖案 ----
const SLOTS = ["main", "idle", "listening", "processing", "confirming", "error"];
const fileName = (p) => p.split(/[\\/]/).pop();

function showLook(s) {
  $("privacyMode").checked = s.privacyMode;
  $("voiceReplies").checked = s.voiceReplies;
  const table = $("pictures");
  table.replaceChildren();
  for (const slot of SLOTS) {
    const file = slot === "main" ? s.picture : s.statePictures[slot];
    const tr = document.createElement("tr");
    const fallback = slot === "main" ? T.defaultPicture : T.useMainPicture;
    tr.append(el("td", "name", T.slots[slot]), el("td", "file", file ? fileName(file) : fallback));
    const actions = el("td", "", "");
    const pick = el("button", "", T.pickPng);
    pick.addEventListener("click", async () => showLook(await window.buddy.pickPicture(slot)));
    actions.append(pick);
    if (file) {
      const clear = el("button", "", T.clear);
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
window.buddy.onSettingsChanged((s) => T && showLook(s));

// ---- 夥伴語言 ----
// It changes only 聽寫 and what Claude Code says. The text of this window stays 繁體中文.
$("language").addEventListener("change", async (e) => {
  $("language").value = await window.buddy.setLanguage(e.target.value);
});

function showText(text) {
  T = text;
  for (const e of document.querySelectorAll("[data-text]")) e.textContent = T.html[e.dataset.text];
}

// ---- 開始：先拿到文字，再讀設定 ----
window.buddy.getSettingsText().then((text) => {
  showText(text);
  showSource();
  showKey();
  window.buddy.getLanguage().then((language) => ($("language").value = language));
  window.buddy.getNewVersion().then((on) => {
    $("newVersion").checked = on;
    showLiveUsage();
  });
  window.buddy.getCallVoice().then((voice) => ($("callVoice").value = voice));
  window.buddy.getEarphoneKey().then((on) => ($("earphoneKey").checked = on));
  window.buddy.getCursorOverlay().then((on) => ($("cursorOverlay").checked = on));
  window.buddy.getPermissions().then(showPermissions);
  window.buddy.getHeardWords().then(showHeardWords);
  window.buddy.getShortcuts().then(showShortcuts);
  showHistory();
  setInterval(showHistory, 1000);
  window.buddy.getLook().then(showLook);
});
