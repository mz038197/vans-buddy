// Spoken text from the transcription, made ready for matching.

/** Remove spaces, punctuation and symbols, and use lower case: 「好， OK！」 → 「好ok」. */
export const stripSpoken = (s: string) => s.replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase();
