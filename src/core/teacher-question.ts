// 確認點: what the teacher can agree to, and the plain yes.
import { plain } from "./fixed-phrases";

/** What the teacher can agree to, for the 工具關卡. */
export type ConfirmedAction = "pay" | "send" | "delete" | "close";

/** Only a short yes, and no condition. 「好」 two times is still one answer. */
const PLAIN_YES = /^(?:好[的啊]?|可以|對|嗯|ok|okay|yes|sure)+$/;
export const isPlainYes = (text: string): boolean => PLAIN_YES.test(plain(text));
