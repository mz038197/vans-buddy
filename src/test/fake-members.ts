// Three 組員 that the test plays together: each text with words of the teacher is one thing, and the test says when it starts and how it ends.
// For the tests of what the 夥伴 does around the work: 待回報, 隱私模式, 聽寫, the 對話 and the words that reach a 組員.
import type { TeamBuddy } from "../core/team-buddy";
import type { BuddyLanguage } from "../core/language";
import type { MemberId } from "../core/things";
import { FakeAgent, flush } from "./fakes";

/** `prompts`: only what the teacher said in each text. */
export class FakeTeam extends FakeAgent {
  private buddy: TeamBuddy | null = null;
  private readonly words: string[] = [];
  /** The name of the thing of each 組員 at work, oldest first. */
  private things: { member: MemberId; words: string }[] = [];
  /** The notices of the 夥伴. */
  readonly notices: string[] = [];

  workFor(buddy: TeamBuddy): void {
    this.buddy = buddy;
  }
  override get prompts(): string[] {
    return this.words;
  }

  protected override got(member: MemberId, text: string, language: BuddyLanguage, steered: boolean) {
    super.got(member, text, language, steered);
    const words = text.split("\n").flatMap((line) => /^老師(?:（[^）]*）)?：(.*)$/.exec(line)?.[1] ?? []).join("｜");
    if (!words) return void this.notices.push(text);
    this.words.push(words);
    if (!steered) this.things = [...this.things.filter((one) => one.member !== member), { member, words }];
  }

  private say(kind: "start" | "question" | "done", text: string, more: { failed?: true } = {}) {
    this.things = this.things.filter(({ member }) => this.works(member));
    const [thing] = this.things;
    if (!thing) throw new Error("no 組員 has something to do");
    return this.buddy!.say(thing.member, { kind, text, thing: thing.words, ...more });
  }
  narrate(text: string): void {
    this.say("start", text);
  }
  /** Returns what the 組員 must know. */
  ask(text: string): string {
    return this.say("question", text);
  }
  /** The oldest thing is done. */
  async reply(text: string): Promise<void> {
    this.say("done", text);
    await this.over(this.things.shift()!.member);
  }
  async fail(message: string): Promise<void> {
    this.say("done", message, { failed: true });
    await this.over(this.things.shift()!.member);
  }
}
