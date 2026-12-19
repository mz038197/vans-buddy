// The paid trials of VC-329, in the order of the ticket. The minutes and the money are here and nowhere else.
// THROWAWAY code. A 換算分鐘 is one minute of a call with audio only; a minute of a call that can send video counts 1.4.

export const VIDEO_RATE = 1.4;
export const DOLLARS_PER_MINUTE = 0.05;
/** One request to the small model of the router, about. */
export const DOLLARS_PER_SMALL_CALL = 0.0004;
export const SMALL_CALL_LIMIT = 100;
/** What all trials together may use. At one of them, the call ends and nothing paid can start. */
export const MINUTE_LIMIT = 83;
export const DOLLAR_LIMIT = 4.2;
/** Only for a second try. */
export const RESERVE_MINUTES = 9.5;

export const ITEM_IDS = ["JK", "E", "FG", "L", "LR", "V1", "V2", "V4", "D", "H", "V3"] as const;
export type ItemId = (typeof ITEM_IDS)[number];

/** One part is done at one time. A part that is done stays done when the program closes. */
export interface Part {
  id: string;
  /** The calls of this part, one after the other. Each one ends at its limit, whatever happens. */
  calls: { seconds: number; video: boolean }[];
  /** A second try must fit in the reserve, so a lecture is a little shorter then. */
  againSeconds?: number;
}
export interface Item { id: ItemId; name: string; parts: Part[]; /** What Vans does himself, in minutes. 0: nothing. */ vans: string }

const audio = (seconds: number) => ({ seconds, video: false });
const video = (seconds: number) => ({ seconds, video: true });
const part = (id: string, ...calls: Part["calls"]): Part => ({ id, calls });
/** 10 minutes do not fit in the reserve of 9.5 minutes. The last sentence for the 夥伴 is before this time. */
const LECTURE_AGAIN_SECONDS = 564;
const lecture = (id: string): Part => ({ ...part(id, audio(600)), againSeconds: LECTURE_AGAIN_SECONDS });

export const ITEMS: Item[] = [
  { id: "JK", name: "接通、掛斷、聽寫", parts: ["1", "2", "3", "4", "5"].map((n) => part(n, audio(30))), vans: "0 分鐘" },
  { id: "E", name: "聽懂中文、派對工作", parts: [part("1", audio(300)), part("2", audio(300))], vans: "大約 15 分鐘" },
  { id: "FG", name: "回答快不快、聲音好不好聽", parts: [part("voice")], vans: "1 分鐘" },
  { id: "L", name: "沒有人用的通話會自己結束", parts: ["crash", "offline", "sleep"].map((n) => part(n, audio(85))), vans: "0 分鐘" },
  { id: "LR", name: "router 重新啟動", parts: [part("restart", audio(105))], vans: "大約 5 分鐘" },
  { id: "V1", name: "看懂投影片", parts: [part("slides", video(180))], vans: "0 分鐘" },
  { id: "V2", name: "開始和停止傳螢幕", parts: [part("start-stop", audio(60), video(120))], vans: "0 分鐘" },
  { id: "V4", name: "從螢幕換到鏡頭", parts: [part("switch", video(120))], vans: "0 分鐘" },
  { id: "D", name: "錄你的講課", parts: [part("lecture")], vans: "大約 30 分鐘" },
  { id: "H", name: "聽講課時不插嘴", parts: [lecture("1a"), lecture("1b"), lecture("2")], vans: "0 分鐘" },
  { id: "V3", name: "一邊傳螢幕，一邊聽講課", parts: [part("video", video(600))], vans: "0 分鐘" },
];
export const itemOf = (id: ItemId): Item => ITEMS.find((i) => i.id === id)!;

/** One short call with another voice, when no voice was good enough. */
export const VOICE_AGAIN: Part = part("voice", audio(90));

export const partMinutes = (p: Part, again = false): number =>
  p.calls.reduce((sum, c) => sum + ((again && p.againSeconds ? p.againSeconds : c.seconds) / 60) * (c.video ? VIDEO_RATE : 1), 0);
export const itemMinutes = (item: Item): number => item.parts.reduce((sum, p) => sum + partMinutes(p), 0);
export const dollars = (minutes: number, smallCalls = 0): number => minutes * DOLLARS_PER_MINUTE + smallCalls * DOLLARS_PER_SMALL_CALL;
