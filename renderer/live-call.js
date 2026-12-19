// The side of the 夥伴 in one 通話: sound and pictures out, the 前台 in. src/trial/live/page.ts gives the commands.
// The pictures are drawn here. This page never takes a picture of the screen, and it never opens the camera.
// THROWAWAY code for VC-329.
const emit = (event) => window.live.emit({ at: Date.now(), ...event });
const WIDTH = 1280;
const HEIGHT = 720;
const FRAMES_PER_SECOND = 5;
let pc, channel, ctx, gate, out, clip;
let closing = false;
let pictures = null; // { sender, generator, writer, timer }
let shown = null;

async function open({ microphone, video, loud }) {
  ctx = await silentContext();
  out = ctx.createMediaStreamDestination();
  gate = ctx.createGain();
  gate.connect(out);
  watchSound(ctx, gate, (on, at) => emit({ type: "sound", who: "teacher", on, at }));
  if (microphone) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    ctx.createMediaStreamSource(stream).connect(gate);
  }
  pc = new RTCPeerConnection();
  pc.addTrack(out.stream.getAudioTracks()[0], out.stream);
  if (video) {
    const line = pc.addTransceiver("video", { direction: "sendonly" });
    // H.264 first. The rest stays, so a partner without it can still answer.
    const codecs = RTCRtpSender.getCapabilities("video").codecs;
    line.setCodecPreferences([...codecs.filter((c) => c.mimeType === "video/H264"), ...codecs.filter((c) => c.mimeType !== "video/H264")]);
    pictures = { sender: line.sender };
  }
  channel = pc.createDataChannel("oai-events");
  channel.onmessage = (e) => emit({ type: "data", event: JSON.parse(e.data) });
  const ready = () => pc.connectionState === "connected" && channel.readyState === "open" && emit({ type: "connected" });
  channel.onopen = ready;
  channel.onclose = () => !closing && emit({ type: "lost", why: "對方關掉了連線" });
  pc.onconnectionstatechange = () => {
    ready();
    if (!closing && ["failed", "closed"].includes(pc.connectionState)) emit({ type: "lost", why: "網路連線斷了" });
  };
  pc.ontrack = ({ track }) => {
    const stream = new MediaStream([track]);
    const player = document.getElementById("front");
    // Chromium gives the sound to the meter only when a player has the stream too. Without `loud`, nobody hears it.
    player.muted = !loud;
    player.srcObject = stream;
    watchSound(ctx, ctx.createMediaStreamSource(stream), (on, at) => emit({ type: "sound", who: "front", on, at }));
  };
  await pc.setLocalDescription(await pc.createOffer());
  await new Promise((done) => {
    const limit = setTimeout(done, 3000);
    const check = () => pc.iceGatheringState === "complete" && (clearTimeout(limit), done());
    pc.onicegatheringstatechange = check;
    check();
  });
  return pc.localDescription.sdp;
}

async function play({ bytes }) {
  const sound = await ctx.decodeAudioData(bytes);
  clip?.stop();
  clip = ctx.createBufferSource();
  clip.buffer = sound;
  clip.connect(gate);
  clip.onended = () => emit({ type: "clip", on: false });
  clip.start();
  emit({ type: "clip", on: true });
}

async function framesSent() {
  let n = 0;
  for (const s of (await pictures.sender.getStats()).values()) if (s.type === "outbound-rtp") n += s.framesSent ?? 0;
  return n;
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** The events follow what really leaves the computer, not what this page wants to send. */
async function show(picture) {
  if (!pictures) return;
  const source = picture?.source ?? null;
  const before = shown?.source ?? null;
  shown = picture;
  if (picture && !pictures.timer) {
    const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
    const generator = new MediaStreamTrackGenerator({ kind: "video" });
    const writer = generator.writable.getWriter();
    const frame = () => {
      draw(canvas.getContext("2d"), shown);
      void writer.write(new VideoFrame(canvas, { timestamp: performance.now() * 1000 })).catch(() => {});
    };
    await pictures.sender.replaceTrack(generator);
    pictures.timer = setInterval(frame, 1000 / FRAMES_PER_SECOND);
    frame();
  } else if (!picture && pictures.timer) {
    clearInterval(pictures.timer);
    pictures.timer = null;
    await pictures.sender.replaceTrack(null);
  }
  if (source === before || !pictures) return;
  let sent = await framesSent();
  let last = Date.now();
  if (source) {
    while (!closing && shown?.source === source && (await framesSent()) <= sent) await pause(30);
    if (!closing && shown?.source === source) emit({ type: "video", source });
    return;
  }
  // Two looks with the same number: the last picture is gone.
  for (let same = 0; same < 4 && !closing; ) {
    await pause(40);
    const now = await framesSent();
    if (now > sent) last = Date.now();
    same = now > sent ? 0 : same + 1;
    sent = now;
  }
  if (!closing) emit({ type: "video", source: null, at: last });
}

function draw(g, p) {
  g.fillStyle = p.kind === "room" ? "#d8c7a8" : "#ffffff";
  g.fillRect(0, 0, WIDTH, HEIGHT);
  g.textAlign = "center";
  g.textBaseline = "middle";
  const font = (size) => (g.font = `700 ${size}px "Microsoft JhengHei UI", sans-serif`);
  if (p.kind === "word") {
    g.fillStyle = "#111111";
    font(p.text.length > 3 ? 220 : 320);
    g.fillText(p.text, WIDTH / 2, HEIGHT / 2);
  }
  if (p.kind === "shape") shape(g, p.shape, p.colour, WIDTH / 2, HEIGHT / 2, 240);
  if (p.kind === "count") for (let i = 0; i < p.count; i++) shape(g, p.shape, p.colour, (WIDTH * (i + 1)) / (p.count + 1), HEIGHT / 2, 120);
  if (p.kind === "room") {
    // A wall with a note, a table, and a cup on it.
    g.fillStyle = "#8a5a2b";
    g.fillRect(0, 520, WIDTH, 200);
    g.fillStyle = "#ffffff";
    g.fillRect(140, 90, 440, 240);
    g.fillStyle = "#111111";
    font(150);
    g.fillText(p.text, 360, 215);
    g.strokeStyle = p.colour;
    g.lineWidth = 26;
    g.beginPath();
    g.arc(1010, 420, 55, -1.4, 1.4);
    g.stroke();
    g.fillStyle = p.colour;
    g.fillRect(800, 320, 210, 220);
  }
}
function shape(g, name, colour, x, y, r) {
  const path = (points) => {
    g.beginPath();
    for (const [a, b] of points) g.lineTo(x + a * r, y + b * r);
    g.closePath();
  };
  g.fillStyle = colour;
  if (name === "circle") {
    g.beginPath();
    g.arc(x, y, r, 0, 2 * Math.PI);
  }
  if (name === "square") path([[-0.9, -0.9], [0.9, -0.9], [0.9, 0.9], [-0.9, 0.9]]);
  if (name === "triangle") path([[0, -1], [1, 0.8], [-1, 0.8]]);
  if (name === "star") path(Array.from({ length: 10 }, (_, i) => [Math.sin((i * Math.PI) / 5) * (i % 2 ? 0.4 : 1), -Math.cos((i * Math.PI) / 5) * (i % 2 ? 0.4 : 1)]));
  if (name === "arrow") path([[-1.4, -0.3], [0.3, -0.3], [0.3, -0.8], [1.4, 0], [0.3, 0.8], [0.3, 0.3], [-1.4, 0.3]]);
  g.fill();
}

window.live.serve({
  open,
  play,
  show,
  answer: (sdp) => pc.setRemoteDescription({ type: "answer", sdp }),
  send: (event) => channel?.readyState === "open" && channel.send(JSON.stringify(event)),
  hear: (on) => gate && (gate.gain.value = on ? 1 : 0),
  close: () => {
    closing = true;
    pc?.close();
  },
});
