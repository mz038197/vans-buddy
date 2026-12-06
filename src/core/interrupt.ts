// What the teacher says to the 夥伴 itself, not to Claude Code:
// the answer after the 喚醒鍵 while a 指令 runs, and 開新對話.
import { stripSpoken as strip } from "./spoken";

/**
 * - `stop`: cancel the running 指令.
 * - `continue`: do nothing, the 指令 goes on.
 * - `command`: a new 指令. The 夥伴 asks first if it should stop the running one.
 */
export type InterruptVerdict = "stop" | "continue" | "command";

// Only the whole sentence counts. 「停止播放音樂」 is a new 指令, not 「停」; 「stop the music」 is not 「stop」.
// Chinese and English always both count, whatever the 夥伴語言. strip() removes the spaces: 「never mind」 → 「nevermind」.
const STOP = /^(請|先)?(停|停止|停下|停下來|停一下|停掉|中止|取消|算了|不要做了|別做了|不用做了)(吧|了)?$|^(stop|cancel|nevermind|forgetit)$/;
const CONTINUE = /^(請)?(繼續|繼續做|繼續吧|你繼續|沒事|沒事了|沒事繼續|不用停)(吧|了)?$|^(goon|continue|keepgoing)$/;

export function classifyInterrupt(text: string): InterruptVerdict {
  const s = strip(text);
  if (STOP.test(s)) return "stop";
  if (CONTINUE.test(s)) return "continue";
  return "command";
}

const NEW_CONVERSATION = /^(請|幫我)?(開(一個)?新(的)?對話|清除對話|清空對話|清除這個對話)(吧)?$/;

/** 「開新對話」 or 「清除對話」: the 夥伴 opens a new 對話 itself and does not send the sentence to Claude Code. */
export function isNewConversation(text: string): boolean {
  return NEW_CONVERSATION.test(strip(text));
}
