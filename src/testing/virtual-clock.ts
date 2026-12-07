import type { ClockTimer, VoiceClock } from '../telemetry';

interface ScheduledTimer {
  readonly id: number;
  readonly at: number;
  readonly callback: () => void;
}

export class VirtualClock implements VoiceClock {
  private nowMs: number;
  private readonly wallEpochMs: number;
  private nextTimerId = 1;
  private readonly timers = new Map<number, ScheduledTimer>();

  constructor(options: { readonly nowMs?: number; readonly wallEpochMs?: number } = {}) {
    this.nowMs = options.nowMs ?? 0;
    this.wallEpochMs = options.wallEpochMs ?? 1_700_000_000_000;
    if (!Number.isFinite(this.nowMs) || !Number.isFinite(this.wallEpochMs)) {
      throw new RangeError('VirtualClock timestamps must be finite');
    }
  }

  get pendingTimerCount(): number {
    return this.timers.size;
  }

  monotonicNow(): number {
    return this.nowMs;
  }

  wallNow(): number {
    return this.wallEpochMs + this.nowMs;
  }

  setTimeout(callback: () => void, delayMs: number): ClockTimer {
    if (!Number.isFinite(this.nowMs + delayMs)) {
      throw new RangeError('VirtualClock timer deadline must be finite');
    }
    const id = this.nextTimerId++;
    this.timers.set(id, {
      id,
      at: this.nowMs + Math.max(0, delayMs),
      callback,
    });
    return id;
  }

  clearTimeout(timer: ClockTimer): void {
    if (typeof timer !== 'number') return;
    this.timers.delete(timer);
  }

  advanceBy(durationMs: number): void {
    if (durationMs < 0) throw new RangeError('VirtualClock cannot move backwards');
    this.advanceTo(this.nowMs + durationMs);
  }

  advanceTo(targetMs: number): void {
    this.advance(targetMs, 10_000);
  }

  private advance(targetMs: number, maxTimers: number): number {
    if (!Number.isFinite(targetMs)) throw new RangeError('VirtualClock target must be finite');
    if (targetMs < this.nowMs) throw new RangeError('VirtualClock cannot move backwards');

    let executed = 0;
    while (true) {
      const next = this.nextTimerAtOrBefore(targetMs);
      if (!next) break;
      if (executed++ >= maxTimers) throw new Error('VirtualClock timer limit exceeded');
      this.timers.delete(next.id);
      this.nowMs = next.at;
      next.callback();
    }
    this.nowMs = targetMs;
    return executed;
  }

  /** Advances to the next scheduled timestamp and runs its due callbacks. */
  runNext(): boolean {
    const next = this.nextTimerAtOrBefore(Number.POSITIVE_INFINITY);
    if (!next) return false;
    this.advanceTo(next.at);
    return true;
  }

  runAll(options: { readonly maxTimers?: number } = {}): void {
    const maxTimers = options.maxTimers ?? 10_000;
    let executed = 0;
    while (this.pendingTimerCount > 0) {
      const timer = this.nextTimerAtOrBefore(Number.POSITIVE_INFINITY);
      if (!timer) return;
      executed += this.advance(timer.at, maxTimers - executed);
    }
  }

  private nextTimerAtOrBefore(targetMs: number): ScheduledTimer | undefined {
    let selected: ScheduledTimer | undefined;
    for (const timer of this.timers.values()) {
      if (timer.at > targetMs) continue;
      if (
        !selected ||
        timer.at < selected.at ||
        (timer.at === selected.at && timer.id < selected.id)
      ) {
        selected = timer;
      }
    }
    return selected;
  }
}
