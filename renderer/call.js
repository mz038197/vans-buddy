// The 通話頁: the microphone and the WebRTC connection of one 通話. It is in a window that nobody sees.
// It only carries sound, the 視訊 and events. src/main/call-page.ts calls the functions of `call`; src/main/live-call.ts decides.
// Write nothing to the console here: no words and no SDP may go to a log.
const emit = (event) => window.callHost.emit(event);
const ICE_LIMIT_MS = 3000;
const player = document.getElementById("front");
let pc, channel, gate, microphone;
/** The place for the 視訊. It is in each 通話, and it has no track until the teacher chooses a screen (ADR 0011). */
let video;
/** The track of the screen that goes out now. */
let screenTrack = null;
/** The number of the last sendScreen() or stopScreen(). */
let screenRequest = 0;
/** OpenAI looks at only some of the images. */
const SCREEN_IMAGES_PER_SECOND = 5;
let hearing = true;
let silent = false;

const call = {
  /** Returns { sdp }, or { problem: "microphone" }. `sound` false: no microphone and no speaker. */
  async open(sound) {
    if (sound) {
      try {
        microphone = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch {
        return { problem: "microphone" };
      }
      if (silent) closeMicrophone(); // The teacher cancelled while the microphone opened.
    }
    // This audio clock plays into no device. The speaker is the <audio> element, so the echo filter knows its sound.
    const ctx = new AudioContext({ sampleRate: 48000 });
    await ctx.setSinkId({ type: "none" });
    await ctx.resume();
    const out = ctx.createMediaStreamDestination();
    gate = ctx.createGain();
    gate.connect(out);
    setGate();
    if (microphone) ctx.createMediaStreamSource(microphone).connect(gate);
    watchSound(ctx, gate, (on, at) => emit({ type: "sound", who: "teacher", on, at }));

    pc = new RTCPeerConnection();
    pc.addTrack(out.stream.getAudioTracks()[0], out.stream);
    video = pc.addTransceiver("video", { direction: "sendonly" });
    // OpenAI takes only H.264.
    video.setCodecPreferences(RTCRtpSender.getCapabilities("video").codecs.filter((c) => ["video/H264", "video/rtx"].includes(c.mimeType)));
    channel = pc.createDataChannel("oai-events");
    channel.onmessage = (e) => emit({ type: "data", event: JSON.parse(e.data), at: Date.now() });
    const ready = () => pc.connectionState === "connected" && channel.readyState === "open" && emit({ type: "connected" });
    channel.onopen = ready;
    channel.onclose = () => emit({ type: "lost" });
    pc.onconnectionstatechange = () => {
      ready();
      // This one can recover.
      if (pc.connectionState === "disconnected") emit({ type: "interrupted" });
      if (["failed", "closed"].includes(pc.connectionState)) emit({ type: "lost" });
    };
    pc.ontrack = ({ track }) => {
      const stream = new MediaStream([track]);
      // Chromium gives the sound to the meter only when a player has the stream too.
      player.muted = !sound || silent;
      player.srcObject = stream;
      watchSound(ctx, ctx.createMediaStreamSource(stream), (on, at) => emit({ type: "sound", who: "front", on, at }));
    };
    await pc.setLocalDescription(await pc.createOffer());
    // The router takes one complete offer, so wait for all the addresses.
    await new Promise((done) => {
      setTimeout(done, ICE_LIMIT_MS);
      pc.onicegatheringstatechange = () => pc.iceGatheringState === "complete" && done();
      pc.onicegatheringstatechange();
    });
    return { sdp: pc.localDescription.sdp };
  },
  answer: (sdp) => pc.setRemoteDescription({ type: "answer", sdp }),
  send(event) {
    if (channel?.readyState === "open") channel.send(JSON.stringify(event));
  },
  hear(on) {
    hearing = on;
    setGate();
  },
  /** `source`: an id of the desktopCapturer. Returns {}, or { problem }: "refused" when OpenAI takes no 視訊, "screen" when the screen does not open. */
  async sendScreen(source) {
    const request = ++screenRequest;
    closeScreen();
    if (video.currentDirection !== "sendonly") return { problem: "refused" };
    let track;
    try {
      const mandatory = { chromeMediaSource: "desktop", chromeMediaSourceId: source, maxFrameRate: SCREEN_IMAGES_PER_SECOND };
      [track] = (await navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory } })).getVideoTracks();
    } catch {
      return { problem: "screen" };
    }
    // The teacher stopped it, chose another one, or hung up while it opened.
    if (request !== screenRequest || silent) {
      track.stop();
      return {};
    }
    // Sharp words are more important than a smooth movement.
    track.contentHint = "detail";
    track.onended = () => {
      if (track !== screenTrack) return;
      closeScreen();
      window.callHost.screenEnded();
    };
    screenTrack = track;
    await video.sender.replaceTrack(track);
    return {};
  },
  stopScreen() {
    screenRequest++;
    closeScreen();
  },
  silence() {
    silent = true;
    closeScreen();
    setGate();
    closeMicrophone();
    player.muted = true;
  },
};

/** The track stops at once. So no new image comes, even while the sender still has the track. */
function closeScreen() {
  if (!screenTrack) return;
  screenTrack.stop();
  screenTrack = null;
  video.sender.replaceTrack(null).catch(() => {}); // The connection is closed.
}
function setGate() {
  if (gate) gate.gain.value = hearing && !silent ? 1 : 0;
}
// An open microphone keeps a Bluetooth earphone in hands-free mode, also when its sound goes nowhere.
function closeMicrophone() {
  microphone?.getTracks().forEach((t) => t.stop());
}
