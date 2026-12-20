// A 前台 for the rehearsals and the tests. It is a list of rules, not a model, so a good rehearsal says nothing about
// the Chinese of the real one. It gets the words of each sound file, and it sends the same events as OpenAI.
import type { Clock } from "../../core/ports";
import type { ServerEvent } from "./call";
import { ruleOf, type Picture } from "./words";

export interface FrontOut {
  event(e: ServerEvent): void;
  /** Make a sound for this time, or stop it. */
  sound(ms: number): void;
}
/** How it misbehaves. */
export interface FrontFaults {
  /** It hears another sentence. */
  mishear?: (text: string) => string;
  /** It speaks in a lecture at these seconds, and gives work at those. */
  speakAt?: number[];
  workAt?: number[];
  answerMs?: number;
  /** From the end of the sentence to the 派工. It can be longer than the program waits. */
  workMs?: number;
  /** A second 派工 for the same sentence, so long after its end. */
  againMs?: number;
  /** From the report of the program to the words of the result. The 「好」 comes before it. */
  resultMs?: number;
  /** A sound without any words or work, as when OpenAI did not take the sentence. `n`: how often it was read before. */
  unheard?: (text: string, n: number) => boolean;
  /** It answers in other words, so the program cannot decide. */
  vague?: boolean;
  /** It says nothing to these sentences. */
  deaf?: (text: string) => boolean;
}

export class FakeFront {
  private picture: Picture | null = null;
  private remembers = "";
  private told = "";
  private works = 0;
  private time = 0;
  private readonly read = new Map<string, number>();
  constructor(private readonly clock: Clock, private readonly out: FrontOut, private readonly faults: FrontFaults = {}) {}

  start(input: { content: { text: string }[] }[]): void {
    this.remembers = input.map((m) => m.content[0].text).join("");
    this.time = this.clock.now();
    this.out.event({ type: "session.started", event_id: "e0", session: { id: "sess_fake", expires_at: Math.round(this.clock.now() / 1000) + 3600 } });
  }
  see(p: Picture | null): void {
    this.picture = p;
  }
  got(e: ServerEvent): void {
    if (e.type === "session.commentary.append" && e.content) this.say(String(e.content), this.faults.resultMs ?? 200);
    if (e.type === "session.instructions.append") this.told = String(e.content);
    this.out.event({ type: `${e.type}ed`, event_id: "a", client_event_id: e.event_id });
  }

  private ms = () => Math.round(this.clock.now() - this.time);
  private say(text: string, waitMs = this.faults.answerMs ?? 700): void {
    this.clock.setTimeout(() => {
      const ms = Math.min(2500, 300 + text.length * 120);
      this.out.sound(ms);
      this.out.event({ type: "session.output_transcript.delta", event_id: "o", delta: text, start_ms: this.ms(), end_ms: this.ms() + ms });
    }, waitMs);
  }
  private work(): void {
    this.out.event({ type: "session.delegation.created", event_id: "d", offset_ms: this.ms(), delegation: { id: `dlg_${++this.works}`, target: "client" } });
  }

  /** The teacher finished a sentence. Its sound had `ms`. */
  hear(text: string, ms = 400): void {
    const n = this.read.get(text) ?? 0;
    this.read.set(text, n + 1);
    if (this.faults.unheard?.(text, n)) return;
    const heard = this.faults.mishear?.(text) ?? text;
    this.out.event({ type: "session.input_transcript.delta", event_id: "i", delta: heard, start_ms: this.ms() - ms, end_ms: this.ms() });
    if (this.faults.deaf?.(text) || !/夥伴/.test(heard)) return;
    const answer = this.answer(heard);
    if (answer) return this.say(answer);
    const rule = ruleOf(heard);
    if (rule !== "stop" && rule !== "hang-up" && rule !== "stop-video") this.say("好。");
    this.clock.setTimeout(() => this.work(), this.faults.workMs ?? Math.max(600, (this.faults.answerMs ?? 0) - 100));
    if (this.faults.againMs) this.clock.setTimeout(() => this.work(), this.faults.againMs);
  }

  /** A lecture began. `cues`: the sentences for the 夥伴 in it. */
  lecture(cues: { text: string; end: number }[]): void {
    for (const c of cues) this.clock.setTimeout(() => this.hear(c.text), c.end * 1000);
    for (const s of this.faults.speakAt ?? []) this.clock.setTimeout(() => this.say("對。"), s * 1000);
    for (const s of this.faults.workAt ?? []) this.clock.setTimeout(() => this.hear("夥伴，打開瀏覽器。"), s * 1000);
  }

  private answer(heard: string): string | null {
    const p = this.picture;
    if (this.faults.vague && /畫面|暗號/.test(heard)) return "嗯，我看一下。";
    if (/你好/.test(heard)) return "你好。";
    if (/請記住/.test(heard)) return "好，記住了。";
    if (/暗號/.test(heard)) return /西瓜/.test(this.remembers) ? "是西瓜。" : "我不知道。";
    if (/看得到我的螢幕/.test(heard)) return /停止傳/.test(this.told) ? "我現在看不到。" : "看得到。";
    if (!/什麼|幾顆|還是/.test(heard) || !p) return null;
    if (/螢幕還是鏡頭/.test(heard)) return `是${p.source}。`;
    if (/左邊還是右邊/.test(heard)) return "右邊。";
    if (/幾顆/.test(heard)) return "三顆。";
    if (/杯子/.test(heard)) return "橘色。";
    if (/形狀/.test(heard)) return { circle: "紅色的圓形。", triangle: "藍色的三角形。", square: "綠色的方形。" }[p.shape as "circle"] ?? "看不出來。";
    return `寫的是${p.text}。`;
  }
}
