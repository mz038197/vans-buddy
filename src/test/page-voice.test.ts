// The speech port in the main process: one sentence at a time on the 夥伴 page (VC-9).
import { test } from "node:test";
import assert from "node:assert/strict";
import { PageVoice } from "../main/page-voice";
import type { BuddyLanguage } from "../core/language";

function voice() {
  const sent: { channel: string; value?: unknown }[] = [];
  const v = new PageVoice((channel, value) => sent.push({ channel, value }));
  return { v, sent };
}

const zh = (text: string) => ({ text, language: "zh-TW" as BuddyLanguage });

/** Whether the promise has settled now. */
async function settled(p: Promise<void>) {
  let done = false;
  void p.then(() => (done = true));
  await new Promise<void>((r) => setImmediate(r));
  return done;
}

test("念一句話：送到畫面；畫面說念完時才結束", async () => {
  const { v, sent } = voice();
  const spoken = v.speak(zh("好，開始新的對話。"));
  assert.deepEqual(sent, [{ channel: "buddy:speak", value: { id: 1, text: "好，開始新的對話。", lang: "zh-TW", voices: ["zh-TW"] } }]);
  assert.equal(await settled(spoken), false);

  v.ended(1);
  assert.equal(await settled(spoken), true);
});

test("立刻停止：送停止給畫面，這句話結束", async () => {
  const { v, sent } = voice();
  const spoken = v.speak(zh("下一頁"));
  v.stop();
  assert.deepEqual(sent.at(-1), { channel: "buddy:speech-stop", value: undefined });
  assert.equal(await settled(spoken), true);
});

test("新的一句取代舊的一句：舊的結束；舊句晚到的念完通知不結束新句", async () => {
  const { v } = voice();
  const first = v.speak(zh("第一句"));
  const second = v.speak(zh("第二句"));
  assert.equal(await settled(first), true);

  v.ended(1);
  assert.equal(await settled(second), false);
  v.ended(2);
  assert.equal(await settled(second), true);
});

// Each sentence has its own language (VC-71, VC-73).
test("English 的一句：語音依序找 en-US、任何 en-*，都沒有時用系統預設", () => {
  const { v, sent } = voice();
  void v.speak({ text: "Next slide.", language: "en" });
  assert.deepEqual(sent, [
    { channel: "buddy:speak", value: { id: 1, text: "Next slide.", lang: "en-US", voices: ["en-US", "en-*"] } },
  ]);
});

test("一句英文、一句中文：每一句用它自己的語音", () => {
  const { v, sent } = voice();
  void v.speak({ text: "Next slide.", language: "en" });
  void v.speak(zh("已經停下來了。"));
  assert.deepEqual(
    sent.map((s) => (s.value as { lang: string }).lang),
    ["en-US", "zh-TW"],
  );
});
