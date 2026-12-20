// What the paid trials used, and if the next one may start. The file stays on this computer, so a restart goes on from it.
// The router is the authority: its number of this month counts when it is higher than the number in this file.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DOLLAR_LIMIT, dollars, ITEM_IDS, itemMinutes, itemOf, MINUTE_LIMIT, RESERVE_MINUTES, SMALL_CALL_LIMIT, type ItemId } from "./plan";

/** One call that started and has no end in this file. After a crash, the next start ends it. */
export interface OpenCall { callId: string; item: ItemId; rate: number; startedAt: number; /** The time limit of this call, in seconds. */ limit: number }
export interface PartDone { good: boolean; data: unknown }
export interface ItemState { minutes: number; pass: boolean | null; tried: boolean; parts: Record<string, PartDone> }
export interface LiveState {
  version: 1;
  /** The month of the router, for example 2026-12. All paid trials must be in one month, because the limits start again. */
  month: string | null;
  routerMinutes: number;
  /** What ended after that number, when the router did not say the new one. */
  sinceRouter: number;
  /** The part of it that is only an estimate. The number of the router corrects it when the call has surely ended. */
  estimates: { item: ItemId; minutes: number; /** Until then the router can still count more for it. */ until: number }[];
  smallCalls: number;
  locked: string | null;
  openCalls: OpenCall[];
  /** Vans agreed only to this much more of trial E, and to no other paid trial. `from`: the minutes of E before it. `total`: those of all trials. */
  retest?: { from: number; minutes: number; total: number };
  items: Partial<Record<ItemId, ItemState>>;
}
export const newState = (): LiveState => ({ version: 1, month: null, routerMinutes: 0, sinceRouter: 0, estimates: [], smallCalls: 0, locked: null, openCalls: [], items: {} });

export interface StateStore { load(): LiveState; save(state: LiveState): void }

/** A file that cannot be read is an error, not a new start: a new start would forget the money that is gone. */
export class StateFile implements StateStore {
  constructor(private readonly file: string) {}
  load(): LiveState {
    if (!existsSync(this.file)) return newState();
    const state = JSON.parse(readFileSync(this.file, "utf8")) as LiveState;
    if (state.version !== 1 || !Array.isArray(state.openCalls) || typeof state.items !== "object") throw new Error("the state file is not valid");
    return { ...state, estimates: state.estimates ?? [] };
  }
  save(state: LiveState): void {
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.new`, JSON.stringify(state, null, 1));
    renameSync(`${this.file}.new`, this.file);
  }
}

/** The answer of GET /v1/live/usage of the router. */
export interface Usage { month: string; actual_seconds: number; converted_minutes: number; monthly_limit_minutes: number | null }

/** The end of a call needs a few seconds, so stop a little before the limit. */
const MARGIN_MINUTES = 0.1;
/** For a call whose real seconds are not known: the router needs up to 50 seconds to end it. */
export const UNKNOWN_END_SECONDS = 50;
const MINIMUM_SECONDS = 15;

export class Money {
  readonly state: LiveState;
  constructor(private readonly store: StateStore) {
    this.state = store.load();
  }

  save(): void {
    this.store.save(this.state);
  }

  item(id: ItemId): ItemState {
    return (this.state.items[id] ??= { minutes: 0, pass: null, tried: false, parts: {} });
  }

  private ended(): number {
    const own = ITEM_IDS.reduce((sum, id) => sum + (this.state.items[id]?.minutes ?? 0), 0);
    return Math.max(own, this.state.routerMinutes + this.state.sinceRouter);
  }

  /** The calls that run now count too. */
  minutes(now: number): number {
    return this.ended() + this.state.openCalls.reduce((sum, c) => sum + running(c, now), 0);
  }
  dollars(now: number): number {
    return dollars(this.minutes(now), this.state.smallCalls);
  }

  /** The total is used. It locks, and stays locked after a restart. */
  atLimit(now: number): boolean {
    if (this.minutes(now) < MINUTE_LIMIT - MARGIN_MINUTES && this.dollars(now) < DOLLAR_LIMIT - dollars(MARGIN_MINUTES)) return false;
    if (!this.state.locked) {
      this.state.locked = "總額用完了";
      this.save();
    }
    return true;
  }

  /** How much of the reserve is gone: everything that an item used above its own plan. */
  reserveLeft(): number {
    return RESERVE_MINUTES - ITEM_IDS.reduce((sum, id) => sum + Math.max(0, (this.state.items[id]?.minutes ?? 0) - itemMinutes(itemOf(id))), 0);
  }

  /** null: it may start. Otherwise the reason, in words for Vans. */
  refusal(id: ItemId, minutes: number, now: number): string | null {
    if (this.state.locked) return this.state.locked;
    if (minutes === 0) return null;
    if (this.state.retest) {
      if (id !== "E") return "這一項還沒有說好要花錢";
      if (minutes > this.retestMinutesLeft() + 0.001) return "這次說好的時間用完了";
    }
    const planLeft = Math.max(0, itemMinutes(itemOf(id)) - this.item(id).minutes);
    const fromReserve = minutes - planLeft;
    // 0.01: the router rounds to two digits.
    if (fromReserve > this.reserveLeft() + 0.01) return `重做用的預備不夠了：要 ${fromReserve.toFixed(1)} 分鐘，只剩 ${Math.max(0, this.reserveLeft()).toFixed(1)} 分鐘`;
    if (this.minutes(now) + minutes > MINUTE_LIMIT || this.dollars(now) + dollars(minutes) > DOLLAR_LIMIT) return "剩下的錢不夠做完這一項";
    return null;
  }

  retestMinutesLeft(): number {
    const { retest } = this.state;
    if (!retest) return 0;
    // The router can know a call that this file does not, for example when its answer to the start got lost.
    const used = Math.max(this.item("E").minutes - retest.from, this.ended() - retest.total);
    return Math.max(0, retest.minutes - used);
  }

  opened(call: OpenCall): void {
    this.state.openCalls.push(call);
    this.save();
  }

  /**
   * The call ended. `usage`: what the router says now. When it did not answer, or its number is not
   * final, use an estimate that is too high, not too low. Returns the minutes of this call.
   */
  closed(callId: string, usage: Usage | null, now: number): number {
    const call = this.state.openCalls.find((c) => c.callId === callId);
    if (!call) return 0;
    this.state.openCalls = this.state.openCalls.filter((c) => c !== call);
    let used = 0;
    const guess = (more: number, until: number) => {
      this.state.sinceRouter += used = running(call, now, more);
      this.state.estimates.push({ item: call.item, minutes: used, until });
    };
    // While another call runs, the number of the router has both. The last call to end gets the rest.
    if (this.state.openCalls.length) this.state.sinceRouter += used = running(call, now);
    else if (!usage || !this.sameMonth(usage)) guess(UNKNOWN_END_SECONDS, now + UNKNOWN_END_SECONDS * 1000);
    // This call has ended, but the number is not final, or it is the number of another person.
    else if (this.waits(now) || usage.converted_minutes < this.state.routerMinutes) guess(0, now);
    else {
      if (this.state.estimates.length) this.settleEstimates(usage, running(call, now));
      used = Math.max(0, usage.converted_minutes - this.state.routerMinutes - this.state.sinceRouter);
      this.take(usage);
    }
    this.item(call.item).minutes += used;
    this.save();
    return used;
  }

  /** The last call has surely ended now, and the router says the real number. `estimate`: what closed() returned. */
  correct(id: ItemId, estimate: number, usage: Usage, now: number): number {
    const last = this.state.estimates.at(-1);
    if (last) last.until = now;
    if (this.state.openCalls.length || this.waits(now) || !this.sameMonth(usage)) return estimate;
    const before = this.item(id).minutes;
    this.settleEstimates(usage);
    this.take(usage);
    this.save();
    return Math.max(0, estimate + this.item(id).minutes - before);
  }

  /** Take the number of the router when no call runs. false: the month changed, and the trials must stop. */
  seen(usage: Usage, now: number): boolean {
    if (!this.sameMonth(usage)) return false;
    if (!this.state.openCalls.length && !this.waits(now)) {
      this.settleEstimates(usage);
      this.take(usage);
    }
    this.save();
    return true;
  }

  private waits(now: number): boolean {
    return this.state.estimates.some((e) => e.until > now);
  }

  /** The router is the authority, so it replaces the estimates. A lower number than before is the key of another person. `other`: the minutes of the call that ends now. It is not an estimate. */
  private settleEstimates(usage: Usage, other = 0): void {
    const { estimates, routerMinutes, sinceRouter } = this.state;
    const guessed = estimates.reduce((sum, e) => sum + e.minutes, 0);
    if (!guessed || usage.converted_minutes < routerMinutes) return;
    const real = Math.max(0, usage.converted_minutes - routerMinutes - (sinceRouter - guessed) - other);
    for (const e of estimates) this.item(e.item).minutes += e.minutes * (real / guessed - 1);
    this.state.sinceRouter += real - guessed;
  }

  private take(usage: Usage): void {
    this.state.month = usage.month;
    this.state.routerMinutes = usage.converted_minutes;
    this.state.sinceRouter = 0;
    this.state.estimates = [];
  }

  private sameMonth(usage: Usage): boolean {
    if (!this.state.month || this.state.month === usage.month || !this.ended()) return true;
    this.state.locked = "換月份了，費用的上限重新計算，所以要先問凡思";
    return false;
  }

  /** Ask before each request to the small model. false: no more. */
  smallCall(): boolean {
    if (this.state.smallCalls >= SMALL_CALL_LIMIT) return false;
    this.state.smallCalls++;
    this.save();
    return true;
  }
}

/**
 * Each call ends at its limit. When nobody is there to end it, for example because the computer sleeps, the router ends it
 * some seconds later. So hours of sleep do not count. `more`: seconds that can still come.
 */
const running = (c: OpenCall, now: number, more = 0): number => (Math.min(c.limit + UNKNOWN_END_SECONDS, Math.max(MINIMUM_SECONDS, (now - c.startedAt) / 1000) + more) / 60) * c.rate;
