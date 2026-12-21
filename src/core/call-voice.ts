// 夥伴的聲音: the voice of the 前台 in a 通話. OpenAI fixes it when the 通話 starts, so a change applies to the next 通話.

/** Of the voices of OpenAI, only bailin and tanyang are for Chinese. marin is the default of OpenAI. */
export const CALL_VOICES = ["bailin", "tanyang", "marin"] as const;
export type CallVoice = (typeof CALL_VOICES)[number];

/** The voice that the teacher heard and scored 4 of 5 in the trial (VC-329). */
export const DEFAULT_CALL_VOICE: CallVoice = "bailin";

/** A saved or sent value as a voice, or undefined when it is not one. */
export function knownCallVoice(value: unknown): CallVoice | undefined {
  return CALL_VOICES.find((voice) => voice === value);
}
