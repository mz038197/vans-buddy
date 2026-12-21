// 夥伴的聲音 in the settings (VC-394). The voice that goes to the router is tested in live-router.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CALL_VOICES } from "../core/call-voice";
import { TEXT } from "../core/text";
import { SettingsStore } from "../main/settings";

const tempDir = () => mkdtempSync(path.join(tmpdir(), "vans-buddy-test-"));
const withFile = (settings: object) => {
  const dir = tempDir();
  writeFileSync(path.join(dir, "settings.json"), JSON.stringify(settings));
  return new SettingsStore(dir);
};

test("預設的聲音是 bailin；舊設定檔沒有聲音時也是，其他設定照常讀", () => {
  assert.equal(new SettingsStore(tempDir()).callVoice(), "bailin");
  const old = withFile({ privacyMode: true });
  assert.equal(old.callVoice(), "bailin");
  assert.equal(old.load().privacyMode, true);
});

test("設定檔裡的聲音不認得時，用 bailin", () => {
  for (const callVoice of ["cedar", "", null, 3, ["marin"]]) assert.equal(withFile({ callVoice }).callVoice(), "bailin");
});

test("選了聲音會記住；不認得的值不存，回傳原來的聲音", () => {
  const dir = tempDir();
  for (const voice of ["tanyang", "marin", "bailin", "tanyang"]) {
    assert.equal(new SettingsStore(dir).setCallVoice(voice), voice);
    assert.equal(new SettingsStore(dir).callVoice(), voice);
  }
  assert.equal(new SettingsStore(dir).setCallVoice("cedar"), "tanyang");
  assert.equal(new SettingsStore(dir).callVoice(), "tanyang");
});

test("設定視窗的選單有每一個聲音，而且每一個都有名字", () => {
  const html = readFileSync(path.join(__dirname, "..", "..", "renderer", "settings.html"), "utf8");
  const select = /<select id="callVoice">([\s\S]*?)<\/select>/.exec(html)![1];
  const options = [...select.matchAll(/<option value="(\w+)" data-text="(\w+)">/g)].map(([, value, name]) => ({ value, name }));
  assert.deepEqual(options.map((o) => o.value), [...CALL_VOICES]);
  const names: Record<string, string> = TEXT.settingsWindow.html;
  assert.deepEqual(options.map((o) => names[o.name]), ["中文女聲", "中文男聲", "OpenAI 預設的聲音（講中文可能有口音）"]);
});
