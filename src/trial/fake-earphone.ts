// A fake earphone helper for the rehearsal and the tests of trial C. It plays no sound and knows no earphone.
// FAKE_EARPHONE: "ok" | "no-ready" (Windows gives no answer) | "broken" (it ends at once) | "no-sound".
// The line "single" or "double" on stdin stands for a press on the AirPods.
import { createInterface } from "node:readline";

const mode = process.env.FAKE_EARPHONE ?? "ok";
if (mode === "broken") {
  console.error("SMTC setup failed: made-up");
  process.exit(2);
}
if (mode === "no-sound") console.error("silence failed: made-up");
if (mode !== "no-ready") setTimeout(() => console.log("READY"), 100);
createInterface({ input: process.stdin })
  .on("line", (line) => console.log(line === "double" ? "BUTTON NEXT" : "BUTTON PAUSE"))
  .on("close", () => process.exit(0));
