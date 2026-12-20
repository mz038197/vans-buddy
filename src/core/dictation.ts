// What both 夥伴核心 share: one listening with the microphone, and the 聽寫 from its audio to the paste.
// The two cores have different keys, cues and looks, so those are not here.
import type { Heard } from "./heard";
import { needsTranslation, type BuddyLanguage } from "./language";
import type { BuddyPorts, OpenWindow } from "./ports";
import { transcriptionPrompt } from "./vocabulary";

/** A finished recording from the microphone. */
export interface Recording { data: Uint8Array; mime: string }

/** Recordings shorter than this are an accidental click: skip them. */
export const MIN_RECORDING_MS = 500;
/**
 * A recording smaller than this holds no sound: only the webm header (about 110 bytes) and maybe a few frames.
 * Opus at about 32 kbit/s gives some 4 KB each second, so half a second of real sound is well above it.
 */
export const MIN_RECORDING_BYTES = 1000;
/** A 喚醒鍵 press held longer than this is push-to-talk: the release ends the listening. */
export const HOLD_TO_TALK_MS = 400;
/** A listening ends by itself after this time: long enough for a full paragraph of 聽寫. */
export const MAX_LISTEN_MS = 60_000;
/** The silent failure look of a listening from rest stays this long. */
export const LISTENING_FAILED_MS = 1500;

/** What the 夥伴核心 does for its listening. */
export interface ListeningHooks {
  /** Does the 夥伴核心 still listen? When not, the events of the microphone and the limit do nothing. */
  active(): boolean;
  /** The microphone records now. */
  ready(): void;
  /** The microphone failed, or the limit is over: the 夥伴核心 must stop the listening. */
  over(): void;
}

/** One listening: the microphone, its limit, and the words of its audio. */
export class Listening {
  /** When the microphone opened; null until it opens. */
  micReadyAt: number | null = null;
  /** The microphone did not open, or it did not open before the listening limit. */
  private micFailed = false;
  /** How long it recorded: from the open microphone to the end. 0 when it never opened. */
  private ms = 0;
  private windows: Promise<OpenWindow[]> = Promise.resolve([]);
  private limitTimer: unknown = null;

  /** `language`: the 夥伴語言 when the listening started. A change during the listening applies to the next one. */
  constructor(private readonly ports: BuddyPorts, readonly language: BuddyLanguage, private readonly hooks: ListeningHooks) {}

  /** Open the microphone. */
  start(): void {
    const { clock, recorder, windows } = this.ports;
    this.windows = windows.list().catch(() => []);
    recorder.start({
      ready: () => {
        if (!this.hooks.active() || this.micReadyAt !== null) return;
        this.micReadyAt = clock.now();
        this.hooks.ready();
      },
      failed: () => {
        if (!this.hooks.active()) return;
        this.micFailed = true;
        this.hooks.over();
      },
    });
    this.limitTimer = clock.setTimeout(() => {
      this.limitTimer = null;
      if (!this.hooks.active()) return;
      // After the whole limit the microphone still did not open: it hangs.
      if (this.micReadyAt === null) this.micFailed = true;
      this.hooks.over();
    }, MAX_LISTEN_MS);
  }

  /** Close the microphone. The recorder then delivers one recording, also when it is empty. */
  stop(): void {
    const { clock, recorder } = this.ports;
    if (this.limitTimer !== null) clock.clearTimeout(this.limitTimer);
    this.limitTimer = null;
    this.ms = this.micReadyAt === null ? 0 : clock.now() - this.micReadyAt;
    recorder.stop();
  }

  /** Why there is nothing to transcribe (an accidental click, no microphone, or no sound), or null. */
  problem(recording: Recording): string | null {
    const short = this.ms < MIN_RECORDING_MS;
    if (!short && recording.data.byteLength >= MIN_RECORDING_BYTES) return null;
    return this.micFailed ? "microphone failed" : short ? "recording too short" : "no sound";
  }

  /**
   * The words of the audio, with the one prompt of every listening (呼叫詞 and open windows), in the 夥伴語言 of the listening.
   * `fromRest`: the audio of a listening from rest; its words must not be logged. Rejects when it fails.
   */
  async words(recording: Recording, callWords: readonly string[], fromRest = false): Promise<string> {
    const { language } = this;
    const prompt = transcriptionPrompt(language, callWords, await this.windows);
    const request = { audio: recording.data, mime: recording.mime, prompt, language, ...(fromRest ? { fromRest: true as const } : {}) };
    return (await this.ports.transcriber.transcribe(request)).trim();
  }
}

/**
 * How a listening from rest ended. `failed`: nothing was pasted; `why` is for the log and never has the words.
 * `command`: the teacher said a 指令 (only with a 呼叫詞). `done`: the 聽寫 is over, pasted or discarded.
 */
export type DictationEnd =
  | { kind: "failed"; why: string }
  | { kind: "command"; text: string }
  | { kind: "done"; translationFailed: boolean };

/**
 * From the audio of a listening from rest to the paste. `sort` finds the 結尾口令 (and the 呼叫詞) in the words as heard.
 * The 夥伴 translates only the text that stays, and only when it is not in the 夥伴語言 yet. It never rejects.
 */
export async function dictate(
  ports: BuddyPorts,
  listening: Listening,
  recording: Recording,
  callWords: readonly string[],
  sort: (text: string) => Heard,
): Promise<DictationEnd> {
  const problem = listening.problem(recording);
  if (problem !== null) return { kind: "failed", why: problem };
  let text: string;
  try {
    text = await listening.words(recording, callWords, true);
  } catch (err) {
    return { kind: "failed", why: `transcription failed: ${reason(err)}` };
  }
  const heard = sort(text);
  if (heard.kind === "nothing") return { kind: "failed", why: text ? "only the call word" : "empty transcription" };
  if (heard.kind === "command") return heard;
  if (heard.kind === "discard") return { kind: "done", translationFailed: false };
  const { text: pasteText, failed } = await inLanguage(ports, heard.text, listening.language);
  try {
    await ports.paste.paste(pasteText, heard.end);
  } catch (err) {
    return { kind: "failed", why: `paste failed: ${reason(err)}` };
  }
  return { kind: "done", translationFailed: failed };
}

/**
 * The text of a 聽寫 in `language`. When the translation fails or takes too long, the text as heard, so the
 * teacher's words do not get lost. The log gets the reason, never the words.
 */
async function inLanguage(ports: BuddyPorts, text: string, language: BuddyLanguage): Promise<{ text: string; failed: boolean }> {
  if (!needsTranslation(text, language)) return { text, failed: false };
  try {
    return { text: await ports.translator.translate(text, language), failed: false };
  } catch (err) {
    ports.log?.(`translation failed: ${reason(err)}`);
    return { text, failed: true };
  }
}

const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));
