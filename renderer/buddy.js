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

// ---- 視訊: only the local preview can collapse ----
const panel = document.getElementById("video");
const preview = document.getElementById("preview");
const toggle = document.getElementById("toggle-preview");
let camera = false;
function expandPreview(open) {
  toggle.setAttribute("aria-expanded", String(open));
  toggle.title = open ? "收起預覽" : "展開預覽";
  toggle.setAttribute("aria-label", toggle.title);
  preview.classList.toggle("hidden", !open);
  if (!open) preview.removeAttribute("src");
}
toggle.onclick = () => expandPreview(toggle.getAttribute("aria-expanded") !== "true");
window.buddy.onVideo((source) => {
  camera = Boolean(source?.camera);
  document.getElementById("video-name").textContent = source?.text ?? "";
  toggle.classList.toggle("hidden", !camera);
  expandPreview(camera);
  panel.classList.toggle("hidden", !source);
  document.body.classList.toggle("sends-video", Boolean(source));
});
window.buddy.onPreview((frame) => {
  if (camera && !preview.classList.contains("hidden")) preview.src = frame;
});

// ---- cues ----
let audioCtx = null;
function beep(freq, ms, afterMs = 0) {
  audioCtx ??= new AudioContext();
  const o = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  o.frequency.value = freq;
  g.gain.value = 0.15;
  o.connect(g).connect(audioCtx.destination);
  const at = audioCtx.currentTime + afterMs / 1000;
  o.start(at);
  o.stop(at + ms / 1000);
}
// A result goes down and ends. A question goes up two times, like a voice that asks.
const CUES = {
  start: [[988, 90, 0]],
  stop: [[660, 90, 0]],
  result: [[784, 140, 0], [523, 220, 170]],
  question: [[659, 110, 0], [1047, 160, 130], [659, 110, 400], [1047, 160, 530]],
};
window.buddy.onCue((cue) => CUES[cue].forEach((tone) => beep(...tone)));

// ---- recorder ----
let stream = null;
let recorder = null;
let chunks = [];
const MIME = "audio/webm;codecs=opus";

// The microphone takes some time to open (longer for a Bluetooth earphone). A stop can come before it opens.
// `pendingOpen` is the open request that waits for the microphone. A stop in that time sets its `cancelled`.
let pendingOpen = null;

async function startRecording() {
  const openRequest = { cancelled: false };
  pendingOpen = openRequest;
  let micStream = null;
  let openError = null;
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (err) {
    openError = err;
  }
  if (pendingOpen === openRequest) pendingOpen = null;
  if (openError) {
    console.error(`麥克風無法使用：${openError?.name} ${openError?.message}`);
    if (!openRequest.cancelled) window.buddy.microphoneFailed();
    return;
  }
  if (openRequest.cancelled) {
    // The listening ended before the microphone opened: close it again, record nothing.
    micStream.getTracks().forEach((t) => t.stop());
    return;
  }
  stream = micStream;
  chunks = [];
  try {
    recorder = new MediaRecorder(stream, { mimeType: MIME });
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = async () => {
      const blob = new Blob(chunks, { type: MIME });
      recorder = null;
      stopSpeechWatch();
      // Close the microphone after each recording. An open microphone keeps a Bluetooth earphone
      // in hands-free mode, and in that mode its 耳機鍵 does not reach Windows.
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      window.buddy.recorded(await blob.arrayBuffer(), MIME);
    };
    // The 夥伴 plays the start cue now, so the teacher speaks only into an open microphone.
    recorder.onstart = () => window.buddy.microphoneReady();
    recorder.start();
    startSpeechWatch(stream);
  } catch (err) {
    // A stream from an unplugged or changed microphone: get a new one next time.
    console.error(`錄音無法開始：${err?.name} ${err?.message}`);
    stopSpeechWatch();
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    recorder = null;
    window.buddy.microphoneFailed();
  }
}
function stopRecording() {
  if (pendingOpen) pendingOpen.cancelled = true;
  if (recorder) recorder.stop();
  // No microphone: report an empty recording, so the 夥伴 skips it and goes back to idle.
  else window.buddy.recorded(new ArrayBuffer(0), MIME);
}
window.buddy.onRecord((on) => (on ? startRecording() : stopRecording()));

// ---- 說完自動結束 ----
// While it records, the page measures the microphone level. After the teacher spoke and then stayed
// quiet for SPEECH_END_SILENCE_MS, it tells main once. Main (Buddy.speechEnded) decides: it ends only
// a listening that a click started, not 按住說話. With no speech at all, nothing is sent (15 s limit).
const SPEECH_END_SILENCE_MS = 1200;
// RMS of the samples (range 0..1) above this counts as speech. With noiseSuppression on, a quiet room
// is about 0.005 and normal speech near the microphone is 0.03 or more.
const SPEECH_LEVEL = 0.02;
// Speech must be above SPEECH_LEVEL for this long in total, so a short noise (a cough, the start cue) does not count.
const MIN_SPEECH_MS = 200;
const WATCH_EVERY_MS = 50;
let watch = null;

function startSpeechWatch(micStream) {
  stopSpeechWatch();
  audioCtx ??= new AudioContext();
  void audioCtx.resume();
  const source = audioCtx.createMediaStreamSource(micStream);
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser); // not to the speakers
  const samples = new Float32Array(analyser.fftSize);
  let speechMs = 0;
  let quietMs = 0;
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const s of samples) sum += s * s;
    const rms = Math.sqrt(sum / samples.length);
    if (rms > SPEECH_LEVEL) {
      speechMs += WATCH_EVERY_MS;
      quietMs = 0;
    } else {
      quietMs += WATCH_EVERY_MS;
    }
    if (speechMs >= MIN_SPEECH_MS && quietMs >= SPEECH_END_SILENCE_MS) {
      stopSpeechWatch();
      window.buddy.speechEnded();
    }
  }, WATCH_EVERY_MS);
  watch = { timer, source };
}
function stopSpeechWatch() {
  if (!watch) return;
  clearInterval(watch.timer);
  watch.source.disconnect();
  watch = null;
}

// ---- click-through, click and drag ----
// The window is transparent; only the picture, the preview button and the bubble take the mouse.
for (const el of [img, bubble, toggle]) {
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
  if (under !== img && under !== bubble && under !== toggle) window.buddy.hover(false);
});

// Right click: the same menu as the tray.
img.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  window.buddy.menu();
});

// ---- computer voice (each sentence in its own language, src/main/page-voice.ts) ----
// One sentence at a time. The voice queue (src/core/voice.ts) in the main process decides what to speak and when.
// The page tells the main process when a sentence ends by itself. A stopped sentence needs no report.
let speaking = null;
function speak({ id, text, lang, voices }) {
  stopSpeech();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  // The first wanted voice that the computer has ("en-*" is any English voice); else the system default voice.
  const all = speechSynthesis.getVoices();
  const matches = (v, want) => (want.endsWith("*") ? v.lang.startsWith(want.slice(0, -1)) : v.lang === want);
  const voice = voices.map((want) => all.find((v) => matches(v, want))).find(Boolean);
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
