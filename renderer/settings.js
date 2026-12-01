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
