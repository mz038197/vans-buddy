// One change of the state file for VC-329: keep the first reading of 2026-12-20, and let trial E go on with what is missing.
// Run it one time: node dist/trial/live/retest.js <the folder with state.json>. THROWAWAY code.
import { copyFileSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Money, StateFile, type LiveState } from "./money";
import { RETEST_MINUTES } from "./plan";
import { judgeSentence, waitsOf, type TalkData } from "./scripts";
import { Talk, type Heard } from "./talk";
import type { Job } from "./work";
import { plain, SENTENCES } from "./words";

/** What a call leaves in the folder transcripts. */
export interface Transcript { teacher: Heard[]; front: Heard[]; sounds: Talk["sounds"]; jobs: Job[] }

/** `t`: the transcript of the first reading. The score of the voice and the minutes stay. */
export function prepareRetest(state: LiveState, t: Transcript): LiveState {
  const e = state.items.E;
  const data = e?.parts["1"]?.data as TalkData | undefined;
  if (!e || !data || e.parts["2"] || state.retest) throw new Error("the state is not the one after the first reading");
  const talk = Object.assign(new Talk(), { teacher: t.teacher, front: t.front, sounds: t.sounds });
  let from = 0;
  let n = 0;
  const lines = data.lines.map((line, i) => {
    // Nothing came for this sentence, whatever Vans answered about it.
    if (!line.heard && !line.did) return { say: line.say, heard: "", did: "", ok: null, slip: true, missed: "unheard" as const };
    const job = t.jobs[n++];
    if (!job || plain(job.heard) !== plain(line.heard)) throw new Error(`the transcript does not fit sentence ${i + 1}`);
    const said = t.teacher.filter((h) => h.at > from && h.at <= job.at);
    from = job.at;
    const again = judgeSentence(SENTENCES[0][i], line.heard, [job]);
    const wait = talk.waitAfter(said, t.teacher.find((h) => h.at > job.at)?.at ?? Infinity) ?? undefined;
    return { say: line.say, heard: line.heard, did: again.did, ok: again.ok ?? line.ok, slip: false, wait };
  });
  if (n !== t.jobs.length) throw new Error("the transcript has more work than the result");
  return {
    ...state,
    retest: { from: e.minutes, minutes: RETEST_MINUTES, total: new Money({ load: () => state, save: () => {} }).minutes(0) },
    items: { ...state.items, E: { ...e, pass: null, tried: false, parts: { "1": { good: false, data: { ...data, lines, waits: waitsOf(lines) } } } } },
  };
}

if (require.main === module) {
  const folder = process.argv[2];
  const file = path.join(folder, "state.json");
  const transcripts = path.join(folder, "transcripts");
  const names = readdirSync(transcripts).filter((f) => f.startsWith("E-"));
  if (names.length !== 1) throw new Error(`there must be one transcript of E, not ${names.length}`);
  const store = new StateFile(file);
  const next = prepareRetest(store.load(), JSON.parse(readFileSync(path.join(transcripts, names[0]), "utf8")) as Transcript);
  copyFileSync(file, path.join(folder, `state-before-retest-${Date.now()}.json`));
  store.save(next);
  const { lines, waits } = next.items.E!.parts["1"].data as TalkData;
  const sorted = [...waits].sort((a, b) => a - b);
  console.log(JSON.stringify({ right: lines.filter((l) => l.ok).length, wrong: lines.filter((l) => !l.ok && !l.slip).map((l) => l.say), missing: lines.flatMap((l, i) => (l.missed ? [i + 1] : [])), half: sorted[Math.ceil(sorted.length / 2) - 1], most: sorted[Math.ceil(sorted.length * 0.9) - 1], waits: lines.map((l) => l.wait ?? null) }));
}
