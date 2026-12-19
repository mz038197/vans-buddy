// The other side of a rehearsal call, in place of OpenAI. Both hidden windows are on this computer.
// It makes a tone when the fake 前台 speaks, and it says what really arrived. THROWAWAY code for VC-329.
const emit = (event) => window.live.emit({ at: Date.now(), ...event });
let pc, channel, voice, ctx;

async function answer(sdp) {
  ctx = await silentContext();
  const out = ctx.createMediaStreamDestination();
  voice = ctx.createGain();
  voice.gain.value = 0;
  const tone = ctx.createOscillator();
  tone.frequency.value = 300;
  tone.connect(voice);
  voice.connect(out);
  tone.start();
  pc = new RTCPeerConnection();
  pc.addTrack(out.stream.getAudioTracks()[0], out.stream);
  pc.ondatachannel = (e) => {
    channel = e.channel;
    channel.onopen = () => emit({ type: "open" });
    channel.onmessage = (m) => emit({ type: "got", event: JSON.parse(m.data) });
    if (channel.readyState === "open") emit({ type: "open" });
  };
  pc.ontrack = ({ track }) => {
    const stream = new MediaStream([track]);
    if (track.kind === "audio") {
      document.getElementById("teacher").srcObject = stream;
      watchSound(ctx, ctx.createMediaStreamSource(stream), (on, at) => emit({ type: "heard", on, at }));
    } else document.getElementById("picture").srcObject = stream;
  };
  await pc.setRemoteDescription({ type: "offer", sdp });
  await pc.setLocalDescription(await pc.createAnswer());
  await new Promise((done) => {
    const limit = setTimeout(done, 3000);
    const check = () => pc.iceGatheringState === "complete" && (clearTimeout(limit), done());
    pc.onicegatheringstatechange = check;
    check();
  });
  return pc.localDescription.sdp;
}

/** How many pictures arrived, with which codec, and the colour in the middle of the last one. */
async function seen() {
  const stats = [...(await pc.getStats()).values()];
  const video = stats.find((s) => s.type === "inbound-rtp" && s.kind === "video");
  const player = document.getElementById("picture");
  let middle = null;
  if (player.videoWidth) {
    const canvas = new OffscreenCanvas(player.videoWidth, player.videoHeight);
    const g = canvas.getContext("2d");
    g.drawImage(player, 0, 0);
    middle = [...g.getImageData(player.videoWidth / 2, player.videoHeight / 2, 1, 1).data].slice(0, 3);
  }
  return { frames: video?.framesDecoded ?? 0, width: player.videoWidth, codec: stats.find((s) => s.id === video?.codecId)?.mimeType ?? null, middle };
}

let quiet;
window.live.serve({
  answer,
  seen,
  send: (event) => channel?.readyState === "open" && channel.send(JSON.stringify(event)),
  sound: (ms) => {
    voice.gain.value = 0.3;
    clearTimeout(quiet);
    quiet = setTimeout(() => (voice.gain.value = 0), ms);
  },
  close: () => pc?.close(),
});
