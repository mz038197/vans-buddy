// The 夥伴 page: shows state and bubble, plays cues, records the microphone.
// It has no behaviour of its own: it reports clicks and audio to the main process.
const img = document.getElementById("buddy");
const bubble = document.getElementById("bubble");
let state = "idle";

// ---- picture state and bubble ----
window.buddy.onState((s) => {
  state = s;
  img.className = `buddy ${s}`;
  showPicture();
  bubble.classList.toggle("error", s === "error");
  document.getElementById("badge").classList.toggle("hidden", s !== "starting");
  document.getElementById("think").classList.toggle("hidden", s !== "processing");
});

// ---- pictures and blink ----
// look = { main, states: { idle, listening, processing, confirming, error }, blink } as data URLs.
let look = null;
let blinking = false;
function showPicture() {
  if (!look) return;
  const src = blinking && look.blink ? look.blink : look.states[state] ?? look.main;
  if (img.src !== src) img.src = src;
}
window.buddy.onLook((l) => {
  look = l;
  showPicture();
});
// While idle, blink now and then: the eyes-closed picture for the default picture, a small squash otherwise.
function scheduleBlink() {
  setTimeout(() => {
    if (state === "idle" && look) {
      blinking = true;
      if (look.blink) showPicture();
      else img.classList.add("blink");
      setTimeout(() => {
        blinking = false;
        img.classList.remove("blink");
        showPicture();
      }, 160);
    }
    scheduleBlink();
  }, 3000 + Math.random() * 4000);
}
scheduleBlink();
window.buddy.onBubble((text) => {
  bubble.textContent = text ?? "";
  bubble.classList.toggle("hidden", !text);
});

// ---- cues ----
let audioCtx = null;
function beep(freq, ms) {
  audioCtx ??= new AudioContext();
  const o = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  o.frequency.value = freq;
  g.gain.value = 0.15;
  o.connect(g).connect(audioCtx.destination);
  o.start();
  o.stop(audioCtx.currentTime + ms / 1000);
}
window.buddy.onCue((cue) => (cue === "start" ? beep(988, 90) : beep(660, 90)));

// ---- recorder ----
let stream = null;
let recorder = null;
let chunks = [];
const MIME = "audio/webm;codecs=opus";

async function startRecording() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (err) {
    console.error(`麥克風無法使用：${err?.name} ${err?.message}`);
    return;
  }
  chunks = [];
  try {
    recorder = new MediaRecorder(stream, { mimeType: MIME });
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = async () => {
      const blob = new Blob(chunks, { type: MIME });
      recorder = null;
      // Close the microphone after each recording. An open microphone keeps a Bluetooth earphone
      // in hands-free mode, and in that mode its 耳機鍵 does not reach Windows.
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      window.buddy.recorded(await blob.arrayBuffer(), MIME);
    };
    recorder.start();
  } catch (err) {
    // A stream from an unplugged or changed microphone: get a new one next time.
    console.error(`錄音無法開始：${err?.name} ${err?.message}`);
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    recorder = null;
  }
}
function stopRecording() {
  if (recorder) recorder.stop();
  // No microphone: report an empty recording, so the 夥伴 skips it and goes back to idle.
  else window.buddy.recorded(new ArrayBuffer(0), MIME);
}
window.buddy.onRecord((on) => (on ? startRecording() : stopRecording()));

// ---- click-through, click and drag ----
// The window is transparent; only the picture and the bubble take the mouse.
for (const el of [img, bubble]) {
  el.addEventListener("mouseenter", () => window.buddy.hover(true));
  el.addEventListener("mouseleave", () => { if (!press) window.buddy.hover(false); });
}

let press = null;
img.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  img.setPointerCapture(e.pointerId);
  press = { x: e.screenX, y: e.screenY, dragging: false };
  window.buddy.dragStart(e.screenX, e.screenY);
});
img.addEventListener("pointermove", (e) => {
  if (!press) return;
  if (!press.dragging && Math.hypot(e.screenX - press.x, e.screenY - press.y) > 4) press.dragging = true;
  if (press.dragging) window.buddy.dragMove(e.screenX, e.screenY);
});
img.addEventListener("pointerup", (e) => {
  if (!press) return;
  const wasDrag = press.dragging;
  press = null;
  img.releasePointerCapture(e.pointerId);
  if (wasDrag) window.buddy.dragEnd();
  else window.buddy.click();
  const under = document.elementFromPoint(e.clientX, e.clientY);
  if (under !== img && under !== bubble) window.buddy.hover(false);
});

// Right click: the same menu as the tray.
img.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  window.buddy.menu();
});

// ---- computer voice (zh-TW) ----
// One sentence at a time. The voice queue (src/core/voice.ts) in the main process decides what to speak and when.
// The page tells the main process when a sentence ends by itself. A stopped sentence needs no report.
let speaking = null;
function speak({ id, text }) {
  stopSpeech();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "zh-TW";
  const voice = speechSynthesis.getVoices().find((v) => v.lang === "zh-TW");
  if (voice) u.voice = voice;
  const done = () => {
    if (speaking !== u) return; // stopped or replaced: main already knows
    speaking = null;
    window.buddy.spoken(id);
  };
  u.onend = done;
  u.onerror = done;
  speaking = u;
  speechSynthesis.speak(u);
}
function stopSpeech() {
  speaking = null;
  speechSynthesis.cancel();
}
speechSynthesis.getVoices(); // Load the voice list early.
window.buddy.onSpeak(speak);
window.buddy.onSpeechStop(stopSpeech);
