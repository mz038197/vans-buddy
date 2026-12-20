// The line in the settings window about the 通話 of this month (ADR 0011).
import { CallRefused } from "../core/ports";
import { TEXT } from "../core/text";
import { LiveRouter } from "./live-router";
import type { Log } from "./log";
import type { RouterOptions } from "./router";

/** The text for the teacher. It never rejects: when nobody knows the number, the text says so. */
export async function monthlyUsageText(options: RouterOptions, log: Log): Promise<string> {
  try {
    const { minutes, limit } = await new LiveRouter(options, log).usage();
    return TEXT.liveUsage(minutes, limit);
  } catch (err) {
    return err instanceof CallRefused ? TEXT.liveUsageRefused(err.message) : TEXT.liveUsageUnknown;
  }
}
