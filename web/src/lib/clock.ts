/**
 * The session clock (SPEC §6): seconds since the session started, shared with the game. The game
 * iframe gets `epochOrigin` in its URL (#embed&t0=...) and derives the same clock from it, so audio
 * chunk start times and event `t` values are on one timeline.
 */
export class SessionClock {
  private readonly originPerf: number;

  constructor() {
    this.originPerf = performance.now();
  }

  /** Seconds since the session clock started. */
  now(): number {
    return (performance.now() - this.originPerf) / 1000;
  }

  /** The clock origin as Unix epoch milliseconds (high resolution). */
  get epochOrigin(): number {
    return performance.timeOrigin + this.originPerf;
  }
}
