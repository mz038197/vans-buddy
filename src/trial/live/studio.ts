// The real recordings of trial D: ffmpeg for the microphone, and files on this computer only.
import { dialog, type BrowserWindow } from "electron";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { convert, LECTURE_SECONDS, lectureProblem, listMicrophones, measure, microphoneInput, record } from "../lecture";
import { first, loudness, mix, readWav, trim, writeWav } from "./lecture-mix";
import type { Player, Studio } from "./live-flow";
import { bytesOf, HiddenPage } from "./page";

/** Put the sentences into the lecture and save both files. The rehearsal uses it too. */
export async function mixFiles(folder: string, lecture: string, cues: { text: string; file: string }[]): ReturnType<Studio["mix"]> {
  const long = readWav(lecture);
  const m = mix(long, cues.map((c) => ({ text: c.text, sound: readWav(c.file) })));
  if (typeof m === "string") return m;
  const name = (what: string) => path.join(folder, `${what}-${stamp()}.wav`);
  const [listen, second] = [name("listen"), name("second")];
  writeWav(listen, m.whole);
  writeWav(second, first(m.whole, LECTURE_SECONDS));
  const l = loudness(m, long);
  return { listen, listenSeconds: m.whole.samples.length / m.whole.rate, second, spots: m.spots, note: `10 句的音量和講課差 ${Math.abs(l.cueDb - l.lectureDb).toFixed(1)} dB` };
}
export const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

export function realStudio(win: BrowserWindow, folder: string): Studio {
  mkdirSync(folder, { recursive: true });
  return {
    microphones: listMicrophones,
    record: (microphone, name, seconds, seen) => {
      const file = path.join(folder, `${name}-${stamp()}.wav`);
      return { file, ...record(microphoneInput(microphone), file, seconds, seen) };
    },
    hasVoice: (file) => trim(readWav(file)) !== null,
    lectureProblem: async (file) => lectureProblem(await measure(file)),
    choose: async () => (await dialog.showOpenDialog(win, { title: "選你的講課錄音", properties: ["openFile"], filters: [{ name: "錄音或影片", extensions: ["wav", "mp3", "m4a", "aac", "flac", "ogg", "wma", "mp4", "mov", "mkv", "webm"] }] })).filePaths[0] ?? null,
    convert: async (from) => {
      const file = path.join(folder, `lecture-${stamp()}.wav`);
      await convert(from, file);
      return file;
    },
    mix: (lecture, cues) => mixFiles(folder, lecture, cues),
    play: (file, rate, seen): Player => {
      const page = new HiddenPage<{ type: "time"; seconds: number } | { type: "end" }>("live-player.html", false);
      let end = () => {};
      const done = new Promise<void>((resolve, reject) => {
        end = resolve;
        page.on((e) => (e.type === "end" ? resolve() : seen(e.seconds)));
        page.do("play", { bytes: bytesOf(file), rate }).catch((err: Error) => reject(err));
      });
      return {
        done,
        stop: () => {
          end();
          page.close();
        },
        pause: (on) => void page.do("pause", on).catch(() => {}),
      };
    },
    exists: existsSync,
  };
}
