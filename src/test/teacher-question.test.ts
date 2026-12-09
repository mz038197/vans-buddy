// How the 夥伴 reads a spoken answer to a 確認點 (ticket #7).
import { test } from "node:test";
import assert from "node:assert/strict";
import { answerForAgent, classifyAnswer } from "../core/teacher-question";

test("同意的說法", () => {
  for (const s of ["好", "好。", "好的", "可以", "對", "是", "確定", "同意", "沒問題", "送出吧", "OK", "嗯，好"])
    assert.equal(classifyAnswer(s), "agree", s);
});

test("不同意的說法；混在一起時當作不同意", () => {
  for (const s of ["不要", "不要。", "不", "不行", "不可以", "取消", "先不要", "別送", "算了", "停", "不好", "不對", "好，不要", "No"])
    assert.equal(classifyAnswer(s), "disagree", s);
});

test("聽不清楚：空白、無關的話、猶豫", () => {
  for (const s of ["", "  ", "。", "那個", "我想一下", "今天天氣如何"]) assert.equal(classifyAnswer(s), "unclear", s);
});

test("回給 Claude Code 的文字寫明同意或不同意", () => {
  assert.match(answerForAgent({ kind: "agree" }), /同意/);
  assert.match(answerForAgent({ kind: "disagree", reason: "said" }), /不同意.*不要做/);
  assert.match(answerForAgent({ kind: "disagree", reason: "timeout" }), /60 秒.*不同意/);
  assert.match(answerForAgent({ kind: "reply", text: "左邊那個" }), /左邊那個/);
});

// VC-91: Claude Code judges the answer to its own 確認點. The text tells it to act only on a clear yes.
test("確認點的回答：照原文給 Claude Code，明確同意才做；不同意就不做；不明確就再問，不猜", () => {
  const text = answerForAgent({ kind: "confirm_reply", text: "沒錯，刪吧" });
  assert.match(text, /「沒錯，刪吧」/);
  assert.match(text, /明確同意.*才做/);
  assert.match(text, /不同意.*不要做/);
  assert.match(text, /不明確.*ask_teacher.*不要猜/);
});

// The word list stays as the fallback when the model cannot judge a 確認點 of the 夥伴's own (VC-68 cases).
test("詞表：英文的同意、不同意和不清楚", () => {
  for (const s of ["yes", "Yes!", "sure", "OK.", "go ahead", "Sure, go ahead."]) assert.equal(classifyAnswer(s), "agree", s);
  for (const s of ["no", "No.", "don't", "Don't do it", "not now", "no, ok", "OK, no", "好，don't"]) assert.equal(classifyAnswer(s), "disagree", s);
  for (const s of ["maybe", "let me think", "hmm"]) assert.equal(classifyAnswer(s), "unclear", s);
});
