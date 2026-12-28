// A 組長 that the test plays: each message of the 通話 is one thing, and the test says when it starts and how it ends.
// For the tests of what the 夥伴 does around the work: 待回報, 隱私模式, 聽寫, the 對話 and the words that reach the 組長.
import type { BuddyCore } from "../core/buddy-core";
import type { AgentProgress } from "../core/ports";
import { TeamBuddy } from "../core/team-buddy";
import type { BuddyLanguage } from "../core/language";
import { FakeAgent, flush } from "./fakes";

interface Thing { about: number; words: string; over(): void }

/** `prompts`: only what the teacher said in each message. */
export class FakeLead extends FakeAgent {
  private buddy: TeamBuddy | null = null;
  /** What the 組長 did not finish, oldest first. Its turn goes on until then. */
  private things: Thing[] = [];
  /** The number of the newest message. */
  private newest = 0;
  /** The notices of the 夥伴. */
  readonly notices: string[] = [];

  leads(buddy: BuddyCore): void {
    if (!(buddy instanceof TeamBuddy)) throw new Error("the old core has no 組長");
    this.buddy = buddy;
  }

  override prompt(text: string, _progress: AgentProgress, language: BuddyLanguage): Promise<string> {
    const about = Number(/【第 (\d+) 則/.exec(text)?.[1]);
    if (!about) {
      this.notices.push(text);
      return Promise.resolve("");
    }
    this.newest = about;
    const words = text.split("\n").flatMap((line) => /^老師.*?：(.*)$/.exec(line)?.[1] ?? []).join("｜");
    this.prompts.push(words);
    this.promptLanguages.push(language);
    return new Promise((resolve) => this.things.push({ about, words, over: () => resolve("") }));
  }

  override cancel(): void {
    this.cancelCalls++;
    for (const { over } of this.things.splice(0)) over();
  }

  private say(kind: "start" | "question" | "done", text: string, more: { failed?: true; read?: number } = {}) {
    const [thing] = this.things;
    if (!thing) throw new Error("the 組長 has nothing to do");
    return this.buddy!.say({ kind, text, about: thing.about, thing: thing.words, ...more });
  }
  override narrate(text: string): void {
    this.say("start", text);
  }
  /** Returns what the 組長 must know. */
  ask(text: string): string {
    return this.say("question", text, { read: this.newest });
  }
  /** The oldest thing is done. */
  override async reply(text: string): Promise<void> {
    this.say("done", text);
    this.things.shift()!.over();
    await flush();
  }
  override async fail(message: string): Promise<void> {
    this.say("done", message, { failed: true });
    this.things.shift()!.over();
    await flush();
  }
}
