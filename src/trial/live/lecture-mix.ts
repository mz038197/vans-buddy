// Trial D: puts 10 recorded sentences into the pauses of one recorded lecture. Nothing covers the voice of the teacher:
// the rest of the lecture moves back. Only files on this computer; nothing goes to the network.
import { readFileSync, writeFileSync } from "node:fs";
import type { CueSpot } from "./scripts";

/** One channel, 16 bits. */
export interface Sound { rate: number; samples: Int16Array }

export function readWav(file: string): Sound {
  const b = readFileSync(file);
  let rate = 0;
  for (let at = 12; at + 8 <= b.length; ) {
    const name = b.toString("latin1", at, at + 4);
    const size = b.readUInt32LE(at + 4);
    if (name === "fmt ") {
      rate = b.readUInt32LE(at + 12);
      if (b.readUInt16LE(at + 10) !== 1 || b.readUInt16LE(at + 22) !== 16) throw new Error("錄音檔的格式不對");
    }
    if (name === "data") {
      const bytes = b.subarray(at + 8, Math.min(b.length, at + 8 + size));
      const samples = new Int16Array(bytes.length >> 1);
      Buffer.from(samples.buffer).set(bytes.subarray(0, samples.length * 2));
      return { rate, samples };
    }
    at += 8 + size + (size % 2);
  }
  throw new Error("讀不到錄音檔");
}

export function writeWav(file: string, { rate, samples }: Sound): void {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "latin1");
  h.writeUInt32LE(36 + samples.byteLength, 4);
  h.write("WAVEfmt ", 8, "latin1");
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36, "latin1");
  h.writeUInt32LE(samples.byteLength, 40);
  writeFileSync(file, Buffer.concat([h, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)]));
}

const FRAME_SECONDS = 0.02;
/** The loudness of each 20 ms, in dB. */
function frames({ rate, samples }: Sound): { size: number; db: number[] } {
  const size = Math.round(rate * FRAME_SECONDS);
  const db: number[] = [];
  for (let at = 0; at + size <= samples.length; at += size) {
    let sum = 0;
    for (let i = at; i < at + size; i++) sum += samples[i] * samples[i];
    db.push(10 * Math.log10(sum / size / 32768 ** 2 + 1e-10));
  }
  return { size, db };
}
const rank = (list: number[], part: number) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * part))];

interface Level { size: number; db: number[]; quiet: number; loud: number; border: number }
/** The room is quiet at the 10 % mark, and the voice is loud at the 90 % mark. Between them is the border. */
function level(s: Sound): Level {
  const { size, db } = frames(s);
  const quiet = rank(db, 0.1);
  const loud = rank(db, 0.9);
  return { size, db, quiet, loud, border: quiet + (loud - quiet) * 0.35 };
}

export interface Pause { start: number; end: number }
export function pauses(s: Sound, shortest = 0.35): Pause[] {
  const { size, db, quiet, loud, border } = level(s);
  // Without a difference between the voice and the room, there is no pause to find.
  if (loud - quiet < 6) return [];
  const out: Pause[] = [];
  let from = -1;
  for (let i = 0; i <= db.length; i++) {
    if (i < db.length && db[i] < border) {
      if (from < 0) from = i;
    } else if (from >= 0) {
      if ((i - from) * FRAME_SECONDS >= shortest) out.push({ start: from * size, end: i * size });
      from = -1;
    }
  }
  return out;
}

/** The sentence without the silence around it. null: nobody spoke. */
export function trim(s: Sound): Sound | null {
  const { size, db, quiet, loud, border } = level(s);
  const voice = db.map((d, i) => [d, i]).filter(([d]) => d >= border).map(([, i]) => i);
  if (loud < -45 || rank(db, 0.97) - quiet < 10 || voice.length * FRAME_SECONDS < 0.4) return null;
  const keep = Math.round(0.12 / FRAME_SECONDS);
  return { rate: s.rate, samples: s.samples.slice(Math.max(0, voice[0] - keep) * size, (voice.at(-1)! + 1 + keep) * size) };
}

/** The loudness of the voice only, without its pauses. */
function voiceDb(s: Sound): number {
  const { db, border } = level(s);
  const loud = db.filter((d) => d >= border);
  return 10 * Math.log10(loud.reduce((sum, d) => sum + 10 ** (d / 10), 0) / loud.length);
}

/** The first sentence, the time between two, and how far a pause may be from there. All in seconds of the second lecture. */
const FIRST = 45;
const EVERY = 55;
const EARLIER = 20;
const LATER = 8;
const BEFORE = 0.5;
const AFTER = 2.5;

export interface Mixed {
  /** The whole lecture with the sentences in it. It is longer than 10 minutes. */
  whole: Sound;
  spots: CueSpot[];
}

/** Returns words for Vans when it is not possible. */
export function mix(lecture: Sound, cues: { text: string; sound: Sound }[]): Mixed | string {
  const { rate } = lecture;
  const found = pauses(lecture);
  if (!found.length) return "聽不出你在哪裡停頓。講課的聲音可能太小，或旁邊太吵";
  const room = roomTone(lecture, found);
  const want = voiceDb(lecture);
  const out: Int16Array[] = [];
  const spots: CueSpot[] = [];
  let used = 0; // samples of the lecture
  let length = 0; // samples of the result
  const add = (s: Int16Array) => {
    out.push(s);
    length += s.length;
  };
  for (const [i, cue] of cues.entries()) {
    const short = trim(cue.sound);
    if (!short || short.rate !== rate) return `第 ${i + 1} 句沒有錄到聲音，請重錄那一句`;
    const target = (FIRST + i * EVERY - BEFORE) * rate - (length - used); // in samples of the lecture
    const middle = (p: Pause) => Math.round((p.start + p.end) / 2);
    const near = found.filter((p) => middle(p) > used && middle(p) >= target - EARLIER * rate && middle(p) <= target + LATER * rate);
    if (!near.length) return `講課在 ${Math.floor(target / rate / 60)} 分 ${Math.floor((target / rate) % 60)} 秒附近沒有停頓，所以放不進第 ${i + 1} 句`;
    const at = middle(near.reduce((a, b) => (Math.abs(middle(b) - target) < Math.abs(middle(a) - target) ? b : a)));
    add(lecture.samples.subarray(used, at));
    used = at;
    add(room(BEFORE));
    const start = length / rate;
    add(louder(short.samples, want - voiceDb(short), rate));
    spots.push({ text: cue.text, start, end: length / rate });
    add(room(AFTER));
  }
  add(lecture.samples.subarray(used));
  const samples = new Int16Array(length);
  let at = 0;
  for (const s of out) {
    samples.set(s, at);
    at += s.length;
  }
  return { whole: { rate, samples }, spots };
}

export const first = (s: Sound, seconds: number): Sound => ({ rate: s.rate, samples: s.samples.subarray(0, Math.round(seconds * s.rate)) });

/** The same room sound as in the lecture, so that the sentence is not in a hole of silence. It goes back and forth. */
function roomTone(lecture: Sound, found: Pause[]): (seconds: number) => Int16Array {
  const long = found.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a));
  const edge = Math.round((long.end - long.start) / 4);
  const tone = lecture.samples.slice(long.start + edge, long.end - edge);
  return (seconds) => Int16Array.from({ length: Math.round(seconds * lecture.rate) }, (_, i) => {
    const at = i % (2 * tone.length);
    return tone[at < tone.length ? at : 2 * tone.length - 1 - at];
  });
}

/** The same loudness as the lecture, without a distorted peak and without a click at the ends. */
function louder(samples: Int16Array, db: number, rate: number): Int16Array {
  const peak = samples.reduce((m, x) => Math.max(m, Math.abs(x)), 1);
  const gain = Math.min(10 ** (db / 20), 31000 / peak);
  const fade = Math.round(rate * 0.02);
  return samples.map((x, i) => Math.round(x * gain * Math.min(1, i / fade, (samples.length - 1 - i) / fade)));
}

export interface LoudnessCheck { lectureDb: number; cueDb: number }
/** For the result: how loud the sentences are next to the lecture. */
export const loudness = (m: Mixed, lecture: Sound): LoudnessCheck => {
  const all = m.spots.map((q) => voiceDb({ rate: m.whole.rate, samples: m.whole.samples.slice(Math.round(q.start * m.whole.rate), Math.round(q.end * m.whole.rate)) }));
  return { lectureDb: voiceDb(lecture), cueDb: all.reduce((a, b) => a + b, 0) / all.length };
};

/** A made-up lecture for the rehearsals and the tests: a tone that stops often, in a room that is not quite silent. */
export function fakeVoice(seconds: number, o: { rate?: number; volume?: number; talk?: number; rest?: number } = {}): Sound {
  const { rate = 8000, volume = 6000, talk = 4, rest = 0.8 } = o;
  const samples = new Int16Array(Math.round(seconds * rate));
  let seed = 7;
  for (let i = 0; i < samples.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const noise = ((seed >> 16) % 41) - 20;
    const t = i / rate;
    samples[i] = noise + (t % (talk + rest) < talk ? volume * Math.sin(2 * Math.PI * 180 * t) * (0.6 + 0.4 * Math.sin(9 * t)) : 0);
  }
  return { rate, samples };
}
/** One made-up sentence with silence around it. */
export function fakeSentence(volume = 6000, rate = 8000): Sound {
  const s = fakeVoice(5, { rate, volume, talk: 1.6, rest: 9 });
  const late = new Int16Array(s.samples.length);
  late.set(fakeVoice(1, { rate, volume: 0 }).samples);
  late.set(s.samples.subarray(0, s.samples.length - rate), rate);
  return { rate, samples: late };
}
