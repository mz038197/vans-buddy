// Plays the recorded lecture to Vans. src/trial/live/studio.ts gives the commands. THROWAWAY code for VC-329.
const sound = document.getElementById("sound");
sound.onended = () => window.live.emit({ type: "end" });
setInterval(() => !sound.paused && window.live.emit({ type: "time", seconds: sound.currentTime }), 500);

window.live.serve({
  play: ({ bytes, rate }) => {
    sound.src = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
    sound.playbackRate = rate;
    return sound.play();
  },
  pause: (on) => (on ? sound.pause() : sound.play()),
});
