// Draws one screen of the trial window (src/trial/screens.ts) and sends the clicks back.
const $ = (id) => document.getElementById(id);
const typing = $("typing");
// Chromium turns the input method (輸入法) off in a password box. #typing shows the same text, so Vans can read it.
const plain = $("plain");
plain.addEventListener("input", () => (typing.value = plain.value));
/** Each text that the input method held back before it was final. */
let compositions = [];
typing.addEventListener("compositionstart", () => compositions.push(""));
typing.addEventListener("compositionupdate", (e) => compositions.length && (compositions[compositions.length - 1] = e.data));

/** What arrived since the last call. src/trial/app.ts calls it at the end of each stage. */
function takeTyped() {
  const taken = { text: typing.value, compositions };
  compositions = [];
  typing.value = plain.value = "";
  return taken;
}
let screen = null;
// The second click of a double click must not press a button of the next screen, for example 「停止」.
const SETTLE_MS = 500;
let changedAt = 0;

function draw(s) {
  const changed = screen?.id !== s.id;
  if (s.typing && !screen?.typing) takeTyped();
  if (changed) changedAt = performance.now();
  screen = s;
  Object.assign(document.body.dataset, { screen: s.id, hand: s.hand, tone: s.tone ?? "", layout: s.layout });
  document.body.classList.toggle("has-huge", !!s.huge);
  $("hand").textContent = s.strip;
  $("time").textContent = s.time ?? "";
  $("big").textContent = s.big;
  $("huge").textContent = s.huge ?? "";
  $("huge").hidden = !s.huge;
  $("bar").hidden = !s.progress;
  if (s.progress) $("fill").style.width = `${(100 * s.progress.done) / s.progress.total}%`;
  $("lines").replaceChildren(...(s.lines ?? []).map((text) => Object.assign(document.createElement("p"), { textContent: text })));
  typing.hidden = !s.typing;
  typing.readOnly = s.typing === "plain";
  plain.hidden = s.typing !== "plain";
  focusTyping();
  // Keep the buttons while the same screen only counts, so a click is never lost.
  if (changed) $("buttons").replaceChildren(...s.buttons.map(makeButton));
}

const settled = () => performance.now() - changedAt > SETTLE_MS;

function makeButton(b) {
  const el = document.createElement("button");
  el.textContent = b.label;
  if (b.note) el.append(Object.assign(document.createElement("small"), { textContent: b.note }));
  if (b.enter) el.classList.add("main");
  if (b.status) el.classList.add(b.status);
  el.onclick = () => settled() && window.trial.press(screen.id, b.id);
  return el;
}

// Enter: the blue button. Esc: stop. A key that stays down counts once.
window.addEventListener("keydown", (e) => {
  const id = e.key === "Enter" ? screen?.buttons.find((b) => b.enter)?.id : e.key === "Escape" ? "stop" : null;
  if (!id || (e.key === "Enter" && e.target instanceof HTMLButtonElement)) return;
  e.preventDefault();
  if (!e.repeat && (id === "stop" || settled())) window.trial.press(screen.id, id);
});
// The keys of trial A must reach the box, also after a click on another part of the window.
function focusTyping() {
  if (screen?.typing) (screen.typing === "plain" ? plain : typing).focus();
}
window.addEventListener("focus", focusTyping);
window.addEventListener("click", focusTyping);

window.trial.onScreen(draw);
