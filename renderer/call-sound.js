// When does somebody speak? The 通話頁 uses it for both sides. The numbers come from the trial (VC-329).
const STEP_MS = 20;
const ON_MS = 60;
const OFF_MS = 300;
const QUIET_DB = -52;
const ABOVE_ROOM_DB = 12;

/** Calls `tell(on, at)`. `at` is the moment of the sound itself, not the moment when this function was sure. */
function watchSound(ctx, node, tell) {
  const meter = ctx.createAnalyser();
  meter.fftSize = 1024;
  node.connect(meter);
  const wave = new Float32Array(meter.fftSize);
  let room = -70;
  let on = false;
  let since = 0;
  let lastLoud = 0;
  setInterval(() => {
    const now = Date.now();
    meter.getFloatTimeDomainData(wave);
    let sum = 0;
    for (const x of wave) sum += x * x;
    const db = 10 * Math.log10(sum / wave.length + 1e-10);
    const loud = db > Math.max(QUIET_DB, room + ABOVE_ROOM_DB);
    // The room gets quiet at once, and it gets loud only slowly, so a long sentence does not become the room.
    room = db < room ? db : Math.min(-35, room + 0.01);
    if (loud) {
      since ||= now;
      lastLoud = now;
      if (!on && now - since >= ON_MS) tell((on = true), since);
    } else if (now - lastLoud > (on ? OFF_MS : 2 * STEP_MS)) {
      if (on) tell((on = false), lastLoud);
      since = 0;
    }
  }, STEP_MS);
}
