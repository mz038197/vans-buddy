// The 通話頁: the microphone and the WebRTC connection of one 通話. It is in a window that nobody sees.
// It only carries sound, the 視訊 and events. src/main/call-page.ts calls the functions of `call`; src/main/live-call.ts decides.
// Write nothing to the console here: no words and no SDP may go to a log.
const emit = (event) => window.callHost.emit(event);
const ICE_LIMIT_MS = 3000;
const player = document.getElementById("front");
let pc, channel, gate, microphone;
/** The place for the 視訊. It is in each 通話, and it has no track until the teacher chooses a source (ADR 0011). */
let video;
/** The track of the source that goes out now. */
let videoTrack = null;
let videoRequest = null;
/** OpenAI looks at only some of the images. */
const IMAGES_PER_SECOND = 5;
const PREVIEW_FPS = 30;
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
  async cameras() {
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput" && d.deviceId);
    const names = new Set();
    return devices.map(({ deviceId, label }, index) => {
      const base = label.replace(/\s+/g, " ").trim() || String(index + 1);
      let name = base;
      for (let n = 2; names.has(name); n++) name = base + " (" + n + ")";
      names.add(name);
      return { id: "camera:" + deviceId, name: "鏡頭：" + name, place: "" };
    });
  },
  // The trial has a separate 通話頁 with no connection. Only its local preview receives frames.
  async previewCamera({ camera, request }) {
    if (pc || video || !camera) return { problem: "refused" };
    return call.sendVideo({ camera, request }, true);
  },
  /** The main process gives each choice a request number, including repeated choices of the same source. */
  async sendVideo({ camera, screen, request }, localOnly = false) {
    closeVideo();
    if (silent || (!localOnly && video?.currentDirection !== "sendonly")) return { problem: "refused" };
    videoRequest = request;
    const constraints = camera
      ? { deviceId: { exact: camera }, frameRate: { ideal: IMAGES_PER_SECOND } }
      : { mandatory: { chromeMediaSource: "desktop", chromeMediaSourceId: screen, maxFrameRate: IMAGES_PER_SECOND } };
    let track;
    try {
      [track] = (await navigator.mediaDevices.getUserMedia({ audio: false, video: constraints })).getVideoTracks();
    } catch (error) {
      return { problem: error.name || "open" };
    }
    if (request !== videoRequest || silent) {
      track.stop();
      return {};
    }
    track.contentHint = "detail";
    track.onended = () => {
      if (track !== videoTrack) return;
      closeVideo();
      window.callHost.videoEnded(request);
    };
    videoTrack = track;
    try {
      if (!localOnly) await video.sender.replaceTrack(track);
    } catch {
      if (track === videoTrack) closeVideo();
      return { problem: "refused" };
    }
    if (!camera && track === videoTrack && senderDefaults) await setCameraLimit(null);
    if (camera && track === videoTrack) {
      await speedUpPreview(track, localOnly);
      if (track !== videoTrack) return {};
      const playing = preview(track, request);
      if (localOnly && !(await playing)) {
        if (track === videoTrack) closeVideo();
        return { problem: "playback" };
      }
    }
    return {};
  },
  stopVideo: closeVideo,
  silence() {
    silent = true;
    closeVideo();
    setGate();
    closeMicrophone();
    player.muted = true;
  },
};

/** The track stops at once. So no new image comes, even while the sender still has the track. */
function closeVideo() {
  videoRequest = null;
  stopPreview?.();
  stopPreview = null;
  if (!videoTrack) return;
  videoTrack.stop();
  videoTrack = null;
  video?.sender.replaceTrack(null).catch(() => {}); // The connection is closed.
}
// replaceTrack reuses the sender. Do not carry one camera's limit over to the next source.
let senderDefaults;
async function setCameraLimit(rate) {
  try {
    const parameters = video.sender.getParameters();
    if (parameters.encodings.length !== 1) return false;
    const encoding = parameters.encodings[0];
    senderDefaults ??= { maxFramerate: encoding.maxFramerate };
    const original = senderDefaults.maxFramerate;
    if (rate) encoding.maxFramerate = Math.min(original ?? rate, rate);
    else if (original === undefined) delete encoding.maxFramerate;
    else encoding.maxFramerate = original;
    await video.sender.setParameters(parameters);
    return true;
  } catch {
    return false;
  }
}

// Keep the negotiated capture dimensions. Only raise the camera rate after the sender accepts its limit.
async function speedUpPreview(track, localOnly) {
  const { width, height, frameRate } = track.getSettings();
  if (!width || !height || !frameRate || frameRate >= PREVIEW_FPS) {
    if (!localOnly && senderDefaults) await setCameraLimit(null);
    return;
  }
  if (!localOnly && !(await setCameraLimit(frameRate))) return;
  if (track !== videoTrack) return;
  try {
    await track.applyConstraints({
      width: { exact: width }, height: { exact: height }, frameRate: { ideal: PREVIEW_FPS },
    });
  } catch {
    // Unsupported settings leave the original capture in place.
  }
}

// A local thumbnail from the same track. Never open a second camera or write a frame to disk.
let stopPreview;
function preview(track, request) {
  const player = document.createElement("video");
  player.muted = true;
  player.srcObject = new MediaStream([track]);
  const playing = player.play().then(() => true, () => false);
  const canvas = document.createElement("canvas");
  canvas.width = Math.min(720, track.getSettings().width || 720);
  const timer = setInterval(() => {
    if (!player.videoWidth || player.readyState < 2) return;
    const height = Math.round(canvas.width * player.videoHeight / player.videoWidth);
    if (canvas.height !== height) canvas.height = height;
    canvas.getContext("2d").drawImage(player, 0, 0, canvas.width, canvas.height);
    window.callHost.preview(request, canvas.toDataURL("image/jpeg", 0.75));
  }, 1000 / PREVIEW_FPS);
  stopPreview = () => {
    clearInterval(timer);
    player.srcObject = null;
  };
  return playing;
}

function setGate() {
  if (gate) gate.gain.value = hearing && !silent ? 1 : 0;
}
// An open microphone keeps a Bluetooth earphone in hands-free mode, also when its sound goes nowhere.
function closeMicrophone() {
  microphone?.getTracks().forEach((t) => t.stop());
}
