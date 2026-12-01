export type BuddyState = "idle" | "listening" | "processing" | "error";
export type Cue = "start" | "stop";
export interface OpenWindow { process: string; title: string }
export interface TranscribeRequest { audio: Uint8Array; mime: string; prompt: string }
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}
export interface BuddyPorts {
  clock: Clock;
  recorder: { start(): void; stop(): void };
  transcriber: { transcribe(req: TranscribeRequest): Promise<string> };
  windows: { list(): Promise<OpenWindow[]> };
  view: {
    setState(state: BuddyState): void;
    showBubble(text: string): void;
    hideBubble(): void;
    playCue(cue: Cue): void;
  };
}
